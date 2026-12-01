import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { pool } from '../db/pool';
import { config } from '../config';
import { check, HttpError, today, transaction } from '../utils/http';
import { ensureRentCharges, rentAccount } from './rent';
import { payChangu, ProviderPayment } from './paychangu';
import { notifyOwnerOfPayment } from './paymentNotifications';
import { previewRentAllocations, allocateVerifiedRentPayment, rentPaymentSchedule, reflowTenantRentBalances } from './rentPaymentAllocation';

const cents = (value: string | number) => {
  const s = String(value); const m = s.match(/^(-?\d+)(?:\.(\d{1,2}))?$/); check(!!m, 'Invalid monetary amount.');
  const sign = m![1].startsWith('-') ? -1n : 1n;
  return BigInt(m![1]) * 100n + sign * BigInt((m![2] || '').padEnd(2, '0') || '0');
};
const formatCents = (value: bigint) => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
const money = (value: string | number) => (Number(cents(value)) / 100).toFixed(2);
const outstanding = (account: { expectedAmount: number; openingBalance: number; amountPaid: number }) => (Number(cents(account.expectedAmount) - cents(account.openingBalance) - cents(account.amountPaid)) / 100).toFixed(2);

export class LookupService {
  async lookup(phone: string) {
    check(config.paychanguConfigured, 'Online rent payments are not configured.', 503);
    const matches = await pool.query(`SELECT t.id,t.first_name,t.middle_name,t.last_name,t.reg_number,r.identifier AS room,u.name AS hostel
      FROM tenants t LEFT JOIN rooms r ON r.id=t.room_id LEFT JOIN housing_units u ON u.id=r.housing_unit_id
      WHERE t.phone_normalized=$1 AND t.deleted_at IS NULL AND t.checkout_date IS NULL`, [phone]);
    if (matches.rowCount !== 1) return null;
    const t = matches.rows[0], period = today().slice(0, 7);
    await transaction(async db => { await ensureRentCharges(db, t.id, period); await reflowTenantRentBalances(db, t.id); });
    const account = await rentAccount(pool, t.id, period);
    const balance = outstanding(account);
    const tokenBalance = cents(balance) > 0n ? balance : '0.00';
    const token = jwt.sign({ sub: t.id, charge: account.chargeId, period, balance: tokenBalance }, config.lookupTokenSecret, { expiresIn: config.lookupTokenTtl });
    const [schedule, history] = await Promise.all([
      rentPaymentSchedule(pool, t.id, period),
      pool.query(`SELECT r.payment_date,r.amount,r.payment_method,c.month AS period,r.payment_attempt_id,p.reference
        FROM rent_receipts r JOIN rent_charges c ON c.id=r.charge_id LEFT JOIN payment_attempts p ON p.id=r.payment_attempt_id
        WHERE c.tenant_id=$1 AND r.reversed_at IS NULL ORDER BY r.payment_date DESC,r.created_at DESC LIMIT 50`, [t.id]),
    ]);
    const amountDue = cents(account.expectedAmount) - cents(account.openingBalance);
    return { student: { display_name: [t.first_name, t.middle_name, t.last_name].filter(Boolean).join(' '), student_number: t.reg_number || '', hostel: t.hostel || '', room: t.room || '' }, rental: { period, currency: config.currency, monthly_rent: money(account.expectedAmount), amount_due: money(amountDue > 0n ? Number(amountDue) / 100 : 0), amount_paid: money(account.amountPaid), outstanding_balance: tokenBalance, schedule }, payment_history: history.rows, lookup_token: token };
  }
}

type Claims = { sub: string; charge: string; period: string; balance: string };
function readToken(raw: unknown): Claims {
  check(typeof raw === 'string' && raw.length <= 2048, 'Invalid lookup token.');
  try { const claims = jwt.verify(raw, config.lookupTokenSecret) as Claims; check(!!claims.sub && !!claims.charge && /^\d{4}-\d{2}$/.test(claims.period), 'Invalid lookup token.'); return claims; }
  catch { throw new HttpError(400, 'Invalid or expired lookup token.'); }
}

export class PaymentInitiationService {
  private async quoteInTransaction(db: import('pg').PoolClient, token: Claims, amount: string) {
    await ensureRentCharges(db, token.sub, token.period);
    await rentAccount(db, token.sub, token.period, true);
    await reflowTenantRentBalances(db, token.sub);
    const account = await rentAccount(db, token.sub, token.period);
    const current = outstanding(account);
    const currentCents = Number(current) > 0 ? cents(current) : 0n;
    check(currentCents === cents(token.balance), 'The balance changed. Please look it up again.');
    const requestedCents = cents(amount);
    check(requestedCents > 0n && requestedCents <= 999999999999n, 'Invalid payment amount.');
    check(requestedCents >= cents(config.minPayment), 'Payment is below the minimum allowed amount.');
    check(config.allowPartial || requestedCents >= currentCents, 'Only full rent or advance payments are allowed.');
    check(account.chargeId, 'No payable rental period found.');
    const allocationPreview = await previewRentAllocations(db, token.sub, token.period, requestedCents);
    return { amount, currentBalance: formatCents(currentCents), currency: config.currency, payment_type: requestedCents < currentCents ? 'PARTIAL' : requestedCents === currentCents ? 'SETTLEMENT' : 'ADVANCE', allocation_preview: allocationPreview };
  }

  async quote(rawToken: unknown, requested: unknown) {
    const token = readToken(rawToken);
    const amount = money(requested as string | number);
    return transaction(db => this.quoteInTransaction(db, token, amount));
  }

  async initiate(rawToken: unknown, requested: unknown, ip?: string) {
    check(config.paychanguConfigured, 'Online rent payments are not configured.', 503);
    const token = readToken(rawToken); const amount = money(requested as string | number); check(cents(amount) > 0n, 'Invalid payment amount.');
    const existing = await pool.query(`SELECT reference,checkout_url,status,amount FROM payment_attempts WHERE student_id=$1 AND rental_invoice_id=$2 AND amount=$3 AND status IN ('PENDING','PROCESSING') AND expires_at>now() ORDER BY created_at DESC LIMIT 1`, [token.sub, token.charge, amount]);
    if (existing.rowCount) return { checkout_url: existing.rows[0].checkout_url, reference: existing.rows[0].reference };
    const created = await transaction(async db => {
      const quote = await this.quoteInTransaction(db, token, amount);
      const account = await rentAccount(db, token.sub, token.period, true);
      check(account.chargeId, 'No payable rental period found.');
      const reference = `GM-${crypto.randomBytes(16).toString('hex')}`;
      const result = await db.query(`INSERT INTO payment_attempts(reference,student_id,rental_invoice_id,amount,currency,status,balance_snapshot,initiated_ip,expires_at)
        VALUES($1,$2,$3,$4,$5,'PENDING',$6,$7,now()+($8 || ' minutes')::interval) RETURNING id,reference`, [reference, token.sub, account.chargeId, amount, config.currency, quote.currentBalance, ip || null, String(config.pendingExpiryMinutes)]);
      return { id: result.rows[0].id, reference, amount, allocationPreview: quote.allocation_preview, student: await db.query('SELECT first_name,last_name,email FROM tenants WHERE id=$1', [token.sub]) };
    });
    console.info('PayChangu payment initiated', { reference: created.reference, amount: created.amount, currency: config.currency });
    try {
      const student = created.student.rows[0];
      const checkoutUrl = await payChangu.createCheckout({ reference: created.reference, amount: created.amount, firstName: student.first_name, lastName: student.last_name, email: student.email });
      await pool.query('UPDATE payment_attempts SET checkout_url=$2,updated_at=now() WHERE id=$1', [created.id, checkoutUrl]);
      console.info('PayChangu checkout redirect prepared', { reference: created.reference });
      return { checkout_url: checkoutUrl, reference: created.reference, allocation_preview: created.allocationPreview };
    } catch (error) {
      console.error('PayChangu checkout initiation failed', { reference: created.reference, reason: error instanceof Error ? error.message : String(error) });
      await pool.query("UPDATE payment_attempts SET status='FAILED',failure_reason='Checkout provider unavailable',updated_at=now() WHERE id=$1 AND status='PENDING'", [created.id]);
      throw new HttpError(503, 'Payment service is temporarily unavailable.');
    }
  }
}

export class PaymentVerificationService {
  private inFlight = new Map<string, Promise<string>>();

  async verifyAndPost(reference: string, eventId?: string): Promise<string> {
    const running = this.inFlight.get(reference);
    if (running) {
      console.info('PayChangu verification coalesced', { reference, eventId: eventId || null });
      return running;
    }
    const verification = this.verifyAndPostOnce(reference, eventId);
    this.inFlight.set(reference, verification);
    try { return await verification; }
    finally { if (this.inFlight.get(reference) === verification) this.inFlight.delete(reference); }
  }

  private async verifyAndPostOnce(reference: string, eventId?: string): Promise<string> {
    console.info('PayChangu verification started', { reference, eventId: eventId || null });
    const attempt = await pool.query(`SELECT p.*,t.first_name,t.middle_name,t.last_name,t.reg_number,c.month AS rental_month
      FROM payment_attempts p JOIN tenants t ON t.id=p.student_id LEFT JOIN rent_charges c ON c.id=p.rental_invoice_id
      WHERE p.reference=$1`, [reference]);
    if (!attempt.rowCount) { console.warn('PayChangu verification reference not found', { reference, eventId: eventId || null }); return 'unknown_reference'; }
    const a = attempt.rows[0]; let verified: ProviderPayment;
    try { verified = await payChangu.verify(reference); } catch (error) {
      console.error('PayChangu verification unavailable', { reference, eventId: eventId || null, reason: error instanceof Error ? error.message : String(error) });
      return 'verification_deferred';
    }
    const amountMatches = config.allowOverpayment ? cents(verified.amount) >= cents(a.amount) : cents(verified.amount) === cents(a.amount), identityMatches = verified.txRef === a.reference && verified.currency === a.currency;
    let postedAllocations: Array<{ period: string; amount: string }> = [];
    const result = await transaction(async db => {
      await db.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [a.student_id]);
      const locked = await db.query('SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE', [a.id]); const row = locked.rows[0];
      if (row.status === 'SUCCEEDED') return 'already_succeeded';
      if (row.status === 'REVERSED') return 'reversed';
      if (!identityMatches || !amountMatches) { await db.query("UPDATE payment_attempts SET status='PROCESSING',failure_reason='Provider verification mismatch; review required',updated_at=now() WHERE id=$1", [row.id]); return 'mismatch'; }
      const status = verified.status;
      if (status === 'success' || status === 'succeeded') {
        postedAllocations = await allocateVerifiedRentPayment(db, {
          attemptId: row.id,
          tenantId: row.student_id,
          verifiedAmount: verified.amount,
          currentPeriod: today().slice(0, 7),
        });
        await db.query("UPDATE payment_attempts SET status='SUCCEEDED',provider_transaction_id=COALESCE($2,provider_transaction_id),verified_amount=$3,paid_at=now(),updated_at=now() WHERE id=$1", [row.id, verified.reference, verified.amount]);
        return 'succeeded';
      }
      if (['failed', 'cancelled', 'expired'].includes(status)) { await db.query('UPDATE payment_attempts SET status=$2,failure_reason=$3,updated_at=now() WHERE id=$1', [row.id, status.toUpperCase(), `Provider status: ${status}`]); return status; }
      await db.query("UPDATE payment_attempts SET status='PROCESSING',updated_at=now() WHERE id=$1", [row.id]); return 'processing';
    });
    if (result === 'succeeded') {
      await notifyOwnerOfPayment({
        business: 'HOSTEL',
        amount: Number(verified.amount),
        paymentMethod: 'PAYCHANGU',
        paymentDate: today(),
        reference: a.reference,
        payer: [a.first_name, a.middle_name, a.last_name].filter(Boolean).join(' ') + (a.reg_number ? ` (${a.reg_number})` : ''),
        details: `Rent payment allocated to ${postedAllocations.map(line => `${line.period} (${line.amount})`).join(', ')}`,
      });
    }
    console.info('PayChangu payment transition evaluated', { reference: a.reference, status: result, providerStatus: verified.status, amountMatches, identityMatches, eventId: eventId || null });
    return result;
  }
}

export const lookupService = new LookupService();
export const paymentInitiationService = new PaymentInitiationService();
export const paymentVerificationService = new PaymentVerificationService();
