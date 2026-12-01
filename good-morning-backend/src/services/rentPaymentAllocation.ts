import type { PoolClient } from 'pg';
import { check } from '../utils/http';
import { ensureRentCharges } from './rent';

type Db = Pick<PoolClient, 'query'>;
type Charge = { id: string; month: string; expected_amount: string; opening_balance: string; paid: string };
export type RentAllocationLine = { period: string; amount: string };

const cents = (value: string | number | bigint) => {
  if (typeof value === 'bigint') return value;
  const match = String(value).match(/^(-?\d+)(?:\.(\d{1,2}))?$/);
  check(!!match, 'Invalid monetary amount.');
  return BigInt(match![1]) * 100n + (match![1].startsWith('-') ? -1n : 1n) * BigInt((match![2] || '').padEnd(2, '0') || '0');
};
const decimal = (amount: bigint) => {
  const absolute = amount < 0n ? -amount : amount;
  return `${amount < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
};
const nextMonth = (period: string) => {
  const [year, month] = period.split('-').map(Number);
  const next = new Date(Date.UTC(year, month, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
};

async function getTenant(db: Db, tenantId: string, lock = false) {
  const result = await db.query(`SELECT id,move_in_date,checkout_date,monthly_amount,room_id FROM tenants WHERE id=$1 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [tenantId]);
  check(result.rowCount, 'Tenant not found.', 404);
  return result.rows[0] as { id: string; move_in_date: Date | string; checkout_date: Date | string | null; monthly_amount: string; room_id: string | null };
}

async function getExpectedRent(db: Db, tenant: Awaited<ReturnType<typeof getTenant>>, period: string): Promise<bigint> {
  const rate = await db.query(`SELECT COALESCE(
      (SELECT rr.amount FROM room_rates rr WHERE rr.room_id=COALESCE(
        (SELECT h.room_id FROM tenant_room_history h WHERE h.tenant_id=$1 AND h.effective_month <= $2 ORDER BY h.effective_month DESC LIMIT 1),$3)
        AND rr.effective_month <= $2 ORDER BY rr.effective_month DESC LIMIT 1), $4) AS amount`,
    [tenant.id, period, tenant.room_id, tenant.monthly_amount]);
  return cents(rate.rows[0].amount);
}

async function getCharges(db: Db, tenantId: string, lock = false): Promise<Charge[]> {
  const charges = await db.query(`SELECT id,month,expected_amount,opening_balance FROM rent_charges
    WHERE tenant_id=$1 ORDER BY month ${lock ? 'FOR UPDATE' : ''}`, [tenantId]);
  if (!charges.rowCount) return [];
  const ids = charges.rows.map(row => row.id);
  const paid = await db.query(`SELECT charge_id,COALESCE(SUM(amount),0) AS paid FROM rent_receipts
    WHERE charge_id=ANY($1::uuid[]) AND reversed_at IS NULL GROUP BY charge_id`, [ids]);
  const paidByCharge = new Map(paid.rows.map(row => [row.charge_id as string, String(row.paid)]));
  return charges.rows.map(row => ({ ...row, paid: paidByCharge.get(row.id) || '0' }));
}

/** Rebuild cached carry-forward balances after receipts are posted to older periods. */
async function reflowOpeningBalances(db: Db, charges: Charge[]) {
  if (!charges.length) return;
  let opening = cents(charges[0].opening_balance);
  for (let index = 0; index < charges.length; index++) {
    const charge = charges[index];
    if (cents(charge.opening_balance) !== opening) {
      await db.query('UPDATE rent_charges SET opening_balance=$2 WHERE id=$1', [charge.id, decimal(opening)]);
      charge.opening_balance = decimal(opening);
    }
    opening += cents(charge.paid) - cents(charge.expected_amount);
  }
}

export async function reflowTenantRentBalances(db: Db, tenantId: string) {
  const charges = await getCharges(db, tenantId, true);
  await reflowOpeningBalances(db, charges);
}

/** Preview the oldest-period-first distribution without creating future invoices. */
export async function previewRentAllocations(db: Db, tenantId: string, currentPeriod: string, amount: bigint): Promise<RentAllocationLine[]> {
  check(amount > 0n && amount <= 999999999999n, 'Payment amount is outside the supported monetary range.');
  const tenant = await getTenant(db, tenantId);
  check(!tenant.checkout_date, 'This tenant is no longer eligible for rent payments.');
  const charges = await getCharges(db, tenantId);
  let opening = charges.length ? cents(charges[0].opening_balance) : 0n;
  let remaining = amount;
  const plan: RentAllocationLine[] = [];

  for (const charge of charges) {
    const due = cents(charge.expected_amount) - opening - cents(charge.paid);
    const allocation = due > 0n ? (remaining < due ? remaining : due) : 0n;
    if (allocation > 0n) {
      plan.push({ period: charge.month, amount: decimal(allocation) });
      remaining -= allocation;
    }
    opening += cents(charge.paid) + allocation - cents(charge.expected_amount);
  }

  let period = charges.at(-1)?.month || currentPeriod;
  while (remaining > 0n) {
    period = nextMonth(period);
    const expected = await getExpectedRent(db, tenant, period);
    check(expected > 0n, `Rent for ${period} is not configured; the requested amount cannot be fully allocated.`);
    const due = expected - opening;
    check(due > 0n, `Rent for ${period} cannot accept an allocation.`);
    const allocation = remaining < due ? remaining : due;
    plan.push({ period, amount: decimal(allocation) });
    remaining -= allocation;
    opening += allocation - expected;
  }
  return plan;
}

/** Apply an independently verified payment across rent charges in one DB transaction. */
export async function allocateVerifiedRentPayment(db: Db, input: { attemptId: string; tenantId: string; verifiedAmount: string; currentPeriod: string }): Promise<RentAllocationLine[]> {
  const tenant = await getTenant(db, input.tenantId, true);
  check(!tenant.checkout_date, 'Tenant eligibility changed while payment was pending.');
  await ensureRentCharges(db, input.tenantId, input.currentPeriod);
  let charges = await getCharges(db, input.tenantId, true);
  await reflowOpeningBalances(db, charges);

  const plan = await previewRentAllocations(db, input.tenantId, input.currentPeriod, cents(input.verifiedAmount));
  for (const line of plan) {
    await ensureRentCharges(db, input.tenantId, line.period);
    charges = await getCharges(db, input.tenantId, true);
    const charge = charges.find(item => item.month === line.period);
    check(charge, `Could not create rent charge for ${line.period}.`, 500);
    const allocation = await db.query(`INSERT INTO payment_allocations(payment_attempt_id,student_id,rental_invoice_id,amount)
      VALUES($1,$2,$3,$4) ON CONFLICT(payment_attempt_id,rental_invoice_id) DO NOTHING RETURNING id`,
    [input.attemptId, input.tenantId, charge.id, line.amount]);
    check(allocation.rowCount, 'This transaction already has an allocation for the rental period.', 409);
    await db.query(`INSERT INTO rent_receipts(charge_id,amount,payment_method,payment_date,payment_attempt_id,payment_allocation_id)
      VALUES($1,$2,'PAYCHANGU',CURRENT_DATE,$3,$4)`, [charge.id, line.amount, input.attemptId, allocation.rows[0].id]);
    charges = await getCharges(db, input.tenantId, true);
    await reflowOpeningBalances(db, charges);
  }
  const allocated = plan.reduce((total, line) => total + cents(line.amount), 0n);
  check(allocated === cents(input.verifiedAmount), 'Verified payment was not fully allocated.', 409);
  return plan;
}

export async function rentPaymentSchedule(db: Db, tenantId: string, currentPeriod: string) {
  const tenant = await getTenant(db, tenantId);
  const charges = await getCharges(db, tenantId);
  let opening = charges.length ? cents(charges[0].opening_balance) : 0n;
  const byPeriod = new Map<string, { rent: bigint; paid: bigint; due: bigint }>();
  for (const charge of charges) {
    const expected = cents(charge.expected_amount), paid = cents(charge.paid);
    byPeriod.set(charge.month, { rent: expected, paid, due: expected - opening - paid });
    opening += paid - expected;
  }
  const schedule: Array<{ period: string; rent: string; paid: string; balance: string; status: string }> = [];
  let forecastOpening = opening;
  let forecastFrom = charges.at(-1)?.month || previousMonth(currentPeriod);
  for (let offset = -2; offset <= 3; offset++) {
    let period = currentPeriod;
    if (offset < 0) for (let i = 0; i < -offset; i++) period = previousMonth(period);
    if (offset > 0) for (let i = 0; i < offset; i++) period = nextMonth(period);
    if (tenant.move_in_date && period < String(tenant.move_in_date).slice(0, 7)) continue;
    if (tenant.checkout_date && period > String(tenant.checkout_date).slice(0, 7)) continue;
    let entry = byPeriod.get(period);
    if (!entry && period > forecastFrom) {
      let forecastPeriod = nextMonth(forecastFrom);
      while (forecastPeriod <= period) {
        const expected = await getExpectedRent(db, tenant, forecastPeriod);
        entry = { rent: expected, paid: 0n, due: expected - forecastOpening };
        forecastOpening += -expected;
        forecastFrom = forecastPeriod;
        if (forecastPeriod < period) forecastPeriod = nextMonth(forecastPeriod);
        else break;
      }
    }
    const expected = entry?.rent ?? await getExpectedRent(db, tenant, period);
    const paid = entry?.paid ?? 0n;
    const due = entry?.due ?? expected;
    const status = due <= 0n ? 'PAID' : period > currentPeriod ? 'UPCOMING' : paid > 0n ? 'PARTIAL' : 'DUE';
    schedule.push({ period, rent: decimal(expected), paid: decimal(paid), balance: decimal(due > 0n ? due : 0n), status });
  }
  return schedule;
}

function previousMonth(period: string) {
  const [year, month] = period.split('-').map(Number);
  const previous = new Date(Date.UTC(year, month - 2, 1));
  return `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}`;
}
