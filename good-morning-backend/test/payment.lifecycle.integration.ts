import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

const databaseUrl = process.env.PAYMENT_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('Set PAYMENT_TEST_DATABASE_URL to an isolated disposable PostgreSQL database.');
const parsedDatabaseUrl = new URL(databaseUrl);
if (!['127.0.0.1', 'localhost', '::1'].includes(parsedDatabaseUrl.hostname)
  || parsedDatabaseUrl.pathname !== '/payment_lifecycle_test') {
  throw new Error('Payment integration tests only accept a loopback database named payment_lifecycle_test.');
}
process.env.DATABASE_URL = databaseUrl;
process.env.PAYCHANGU_WEBHOOK_SECRET = 'integration-test-webhook-secret';
process.env.PAYCHANGU_SECRET_KEY = 'integration-test-provider-key';
process.env.PAYCHANGU_CALLBACK_URL = 'https://localhost/api/webhooks/paychangu';
process.env.PAYCHANGU_RETURN_URL = 'https://localhost/';
process.env.LOOKUP_TOKEN_SECRET = 'integration-test-lookup-token-secret';
process.env.PAYMENT_CURRENCY = 'MWK';
process.env.ALLOW_PARTIAL_PAYMENTS = 'true';

let pool: (typeof import('../src/db/pool'))['pool'];
let payChangu: (typeof import('../src/services/paychangu'))['payChangu'];
let PaymentVerificationService: (typeof import('../src/services/payment'))['PaymentVerificationService'];
let paymentVerificationService: (typeof import('../src/services/payment'))['paymentVerificationService'];
let paymentInitiationService: (typeof import('../src/services/payment'))['paymentInitiationService'];
let lookupService: (typeof import('../src/services/payment'))['lookupService'];
let config: (typeof import('../src/config'))['config'];
let webhookRouter: express.Router;
let publicPaymentRouter: express.Router;

type ProviderResult = { txRef: string; reference: string | null; amount: string; currency: string; status: string };
const providerResults = new Map<string, ProviderResult | Error | (() => Promise<ProviderResult>)>();
let providerCalls = new Map<string, number>();
let originalVerify: typeof payChangu.verify;
let server: ReturnType<express.Express['listen']>;
let baseUrl = '';

function providerResult(reference: string, overrides: Partial<ProviderResult> = {}): ProviderResult {
  return { txRef: reference, reference: `provider-${reference}`, amount: '25.00', currency: 'MWK', status: 'success', ...overrides };
}

function currentPeriod() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Blantyre', year: 'numeric', month: '2-digit' }).format(new Date());
}
function monthBefore(period: string) {
  const [year, month] = period.split('-').map(Number); const date = new Date(Date.UTC(year, month - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthAfter(period: string) {
  const [year, month] = period.split('-').map(Number); const date = new Date(Date.UTC(year, month, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function fixture(options: { rent?: number; amount?: number; phone?: string; arrears?: number } = {}) {
  const rent = options.rent ?? 25, amount = options.amount ?? 25;
  const reference = `GM-IT-${randomUUID()}`;
  const phone = options.phone || `0999${String(Math.floor(Math.random() * 1000000)).padStart(6, '0')}`;
  const current = currentPeriod(), prior = monthBefore(current), arrears = options.arrears ?? 0;
  const tenant = await pool.query(`INSERT INTO tenants(first_name,last_name,monthly_amount,move_in_date,phone)
    VALUES('Integration','Tenant',$1,to_date($2 || '-01','YYYY-MM-DD'),$3) RETURNING id`, [rent, arrears ? prior : current, phone]);
  let priorChargeId: string | null = null;
  if (arrears) {
    const priorCharge = await pool.query(`INSERT INTO rent_charges(tenant_id,month,expected_amount) VALUES($1,$2,$3) RETURNING id`, [tenant.rows[0].id, prior, rent]);
    priorChargeId = priorCharge.rows[0].id;
    await pool.query(`INSERT INTO rent_receipts(charge_id,amount,payment_method,payment_date) VALUES($1,$2,'CASH',CURRENT_DATE)`, [priorChargeId, rent - arrears]);
  }
  const charge = await pool.query(`INSERT INTO rent_charges(tenant_id,month,expected_amount,opening_balance) VALUES($1,$2,$3,$4) RETURNING id`, [tenant.rows[0].id, current, rent, arrears ? -arrears : 0]);
  await pool.query(`INSERT INTO payment_attempts(reference,student_id,rental_invoice_id,amount,currency,status,balance_snapshot,expires_at)
    VALUES($1,$2,$3,$4,'MWK','PENDING',$5,now()+interval '1 hour')`, [reference, tenant.rows[0].id, charge.rows[0].id, amount, rent]);
  providerResults.set(reference, providerResult(reference, { amount: amount.toFixed(2) }));
  return { reference, attemptId: (await pool.query('SELECT id FROM payment_attempts WHERE reference=$1', [reference])).rows[0].id as string, tenantId: tenant.rows[0].id as string, chargeId: charge.rows[0].id as string, priorChargeId, rent, amount, phone };
}

async function addAttempt(tenantId: string, chargeId: string, amount: number) {
  const reference = `GM-IT-${randomUUID()}`;
  const result = await pool.query(`INSERT INTO payment_attempts(reference,student_id,rental_invoice_id,amount,currency,status,balance_snapshot,expires_at)
    VALUES($1,$2,$3,$4,'MWK','PENDING',$4,now()+interval '1 hour') RETURNING id`, [reference, tenantId, chargeId, amount]);
  providerResults.set(reference, providerResult(reference, { amount: amount.toFixed(2) }));
  return { reference, attemptId: result.rows[0].id as string };
}

async function getStatus(reference: string) {
  const response = await fetch(`${baseUrl}/api/public/rental-payments/status/${encodeURIComponent(reference)}`);
  return { response, data: await response.json() as any };
}

async function postWebhook(reference: string, signatureOverride?: string) {
  const raw = Buffer.from(JSON.stringify({ event_type: 'api.charge.payment', tx_ref: reference, status: 'success' }));
  const signature = signatureOverride || createHmac('sha256', process.env.PAYCHANGU_WEBHOOK_SECRET!).update(raw).digest('hex');
  return fetch(`${baseUrl}/api/webhooks/paychangu`, { method: 'POST', headers: { 'Content-Type': 'application/json', Signature: signature }, body: raw });
}

async function assertPosting(reference: string, attemptId: string, amount: number, allocationsExpected?: number) {
  const attempt = await pool.query('SELECT status,count(*) OVER()::int AS count FROM payment_attempts WHERE reference=$1', [reference]);
  const allocations = await pool.query('SELECT count(*)::int AS count,COALESCE(sum(amount),0) AS amount FROM payment_allocations WHERE payment_attempt_id=$1', [attemptId]);
  const receipts = await pool.query('SELECT count(*)::int AS count,COALESCE(sum(amount),0) AS amount FROM rent_receipts WHERE payment_attempt_id=$1 AND reversed_at IS NULL', [attemptId]);
  assert.equal(attempt.rows[0].status, 'SUCCEEDED');
  assert.equal(attempt.rows[0].count, 1);
  if (allocationsExpected !== undefined) assert.equal(allocations.rows[0].count, allocationsExpected);
  assert.equal(Number(allocations.rows[0].amount), amount);
  assert.equal(receipts.rows[0].count, allocations.rows[0].count);
  assert.equal(Number(receipts.rows[0].amount), amount);
}

before(async () => {
  ({ pool } = await import('../src/db/pool'));
  ({ payChangu } = await import('../src/services/paychangu'));
  ({ PaymentVerificationService, paymentVerificationService, paymentInitiationService, lookupService } = await import('../src/services/payment'));
  ({ config } = await import('../src/config'));
  const { HttpError } = await import('../src/utils/http');
  webhookRouter = (await import('../src/routes/paychangu-webhook.routes')).default;
  publicPaymentRouter = (await import('../src/routes/public-payments.routes')).default;
  originalVerify = payChangu.verify;
  await pool.query(fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8'));
  await pool.query(fs.readFileSync(path.join(__dirname, '../src/db/migrations/20261129_partial_advance_rent_payments.up.sql'), 'utf8'));
  const app = express();
  app.use('/api/webhooks/paychangu', express.raw({ type: 'application/json', limit: '256kb' }), webhookRouter);
  app.use(express.json());
  app.use('/api/public/rental-payments', publicPaymentRouter);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    console.error('Integration test route error', error);
    res.status(500).json({ error: 'test route error' });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind the test HTTP server.');
  baseUrl = `http://127.0.0.1:${address.port}`;
  (payChangu as any).verify = async (reference: string) => {
    providerCalls.set(reference, (providerCalls.get(reference) || 0) + 1);
    const result = providerResults.get(reference);
    if (result instanceof Error) throw result;
    return typeof result === 'function' ? result() : result;
  };
});

after(async () => {
  (payChangu as any).verify = originalVerify;
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await pool.end();
});

test('webhook before portal return posts one verified rent payment', async () => {
  const { reference, attemptId } = await fixture();
  assert.equal((await postWebhook(reference)).status, 200);
  const status = await getStatus(reference);
  assert.equal(status.data.status, 'SUCCEEDED');
  await assertPosting(reference, attemptId, 25, 1);
});

test('portal return before webhook and later webhook remain consistent', async () => {
  const { reference, attemptId } = await fixture();
  const status = await getStatus(reference);
  assert.equal(status.data.status, 'SUCCEEDED');
  assert.equal((await postWebhook(reference)).status, 200);
  await assertPosting(reference, attemptId, 25, 1);
});

test('duplicate valid webhook notifications do not repeat allocations or receipts', async () => {
  const { reference, attemptId } = await fixture();
  assert.equal((await postWebhook(reference)).status, 200);
  assert.equal((await postWebhook(reference)).status, 200);
  const events = await pool.query('SELECT count(*)::int AS count FROM payment_events WHERE payment_attempt_id=$1', [attemptId]);
  assert.equal(events.rows[0].count, 1);
  await assertPosting(reference, attemptId, 25, 1);
});

test('incorrect amount, currency, or provider reference never marks a payment successful', async t => {
  for (const [label, override] of [
    ['amount', { amount: '24.99' }],
    ['currency', { currency: 'USD' }],
    ['reference', { txRef: 'different-transaction' }],
  ] as const) {
    await t.test(label, async () => {
      const { reference, attemptId } = await fixture();
      providerResults.set(reference, providerResult(reference, override));
      const status = await getStatus(reference);
      assert.equal(status.data.status, 'PROCESSING');
      assert.equal(status.data.verification, 'mismatch');
      await assert.equal((await pool.query('SELECT count(*)::int AS count FROM payment_allocations WHERE payment_attempt_id=$1', [attemptId])).rows[0].count, 0);
      await assert.equal((await pool.query('SELECT count(*)::int AS count FROM rent_receipts WHERE payment_attempt_id=$1', [attemptId])).rows[0].count, 0);
    });
  }
});

test('unknown reference and invalid webhook signature cannot create a payment success', async () => {
  const unknown = `GM-UNKNOWN-${randomUUID()}`;
  assert.equal((await postWebhook(unknown)).status, 200);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM payment_attempts WHERE reference=$1', [unknown])).rows[0].count, 0);
  assert.equal((await getStatus(unknown)).response.status, 404);

  const { reference, attemptId } = await fixture();
  assert.equal((await postWebhook(reference, 'not-a-valid-signature')).status, 401);
  assert.equal((await pool.query('SELECT status FROM payment_attempts WHERE id=$1', [attemptId])).rows[0].status, 'PENDING');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM payment_allocations WHERE payment_attempt_id=$1', [attemptId])).rows[0].count, 0);
});

test('provider outage remains pending and a later verified retry succeeds', async () => {
  const { reference, attemptId } = await fixture();
  providerResults.set(reference, new Error('temporary PayChangu outage'));
  const first = await getStatus(reference);
  assert.equal(first.data.status, 'PENDING');
  assert.equal(first.data.verification, 'verification_deferred');
  providerResults.set(reference, providerResult(reference));
  const second = await getStatus(reference);
  assert.equal(second.data.status, 'SUCCEEDED');
  await assertPosting(reference, attemptId, 25, 1);
});

test('pending provider status can later settle as successful', async () => {
  const { reference, attemptId } = await fixture();
  providerResults.set(reference, providerResult(reference, { status: 'pending' }));
  assert.equal((await getStatus(reference)).data.status, 'PROCESSING');
  providerResults.set(reference, providerResult(reference));
  assert.equal((await getStatus(reference)).data.status, 'SUCCEEDED');
  await assertPosting(reference, attemptId, 25, 1);
});

test('provider-confirmed failure stays failed and creates no financial posting', async () => {
  const { reference, attemptId } = await fixture();
  providerResults.set(reference, providerResult(reference, { status: 'failed' }));
  const status = await getStatus(reference);
  assert.equal(status.data.status, 'FAILED');
  assert.equal(status.data.verification, 'failed');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM payment_allocations WHERE payment_attempt_id=$1', [attemptId])).rows[0].count, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM rent_receipts WHERE payment_attempt_id=$1', [attemptId])).rows[0].count, 0);
});

test('concurrent webhook and return checks coalesce verification and post once', async () => {
  const { reference, attemptId } = await fixture();
  let release!: (value: ProviderResult) => void;
  providerResults.set(reference, () => new Promise<ProviderResult>(resolve => { release = resolve; }));
  const webhookPromise = postWebhook(reference);
  const statusPromise = getStatus(reference);
  while (!release) await new Promise(resolve => setTimeout(resolve, 2));
  while (!(await pool.query('SELECT 1 FROM payment_events WHERE payment_attempt_id=$1', [attemptId])).rowCount)
    await new Promise(resolve => setTimeout(resolve, 2));
  await new Promise(resolve => setTimeout(resolve, 20));
  release(providerResult(reference));
  assert.equal((await webhookPromise).status, 200);
  assert.equal((await statusPromise).data.status, 'SUCCEEDED');
  assert.equal(providerCalls.get(reference), 1);
  await assertPosting(reference, attemptId, 25, 1);
});

test('independent service instances serialize concurrent successful verification in PostgreSQL', async () => {
  const { reference, attemptId } = await fixture();
  let release!: (value: ProviderResult) => void;
  let calls = 0;
  const responseGate = new Promise<ProviderResult>(resolve => { release = resolve; });
  providerResults.set(reference, async () => {
    calls += 1;
    if (calls === 2) release(providerResult(reference));
    return responseGate;
  });
  const serviceA = new PaymentVerificationService();
  const serviceB = new PaymentVerificationService();
  const outcomes = await Promise.all([serviceA.verifyAndPost(reference), serviceB.verifyAndPost(reference)]);
  assert.equal(calls, 2);
  assert.deepEqual(outcomes.sort(), ['already_succeeded', 'succeeded']);
  await assertPosting(reference, attemptId, 25, 1);
});

test('already processed transaction does not create downstream financial operations twice', async () => {
  const { reference, attemptId } = await fixture();
  await paymentVerificationService.verifyAndPost(reference);
  await paymentVerificationService.verifyAndPost(reference);
  await postWebhook(reference);
  await assertPosting(reference, attemptId, 25, 1);
});

test('partial rent payment leaves the precise remainder on its month', async () => {
  const f = await fixture({ rent: 100, amount: 40 });
  assert.equal((await getStatus(f.reference)).data.status, 'SUCCEEDED');
  await assertPosting(f.reference, f.attemptId, 40, 1);
  const account = await pool.query(`SELECT c.expected_amount-c.opening_balance-COALESCE(SUM(r.amount),0) AS outstanding
    FROM rent_charges c LEFT JOIN rent_receipts r ON r.charge_id=c.id AND r.reversed_at IS NULL WHERE c.id=$1 GROUP BY c.id`, [f.chargeId]);
  assert.equal(Number(account.rows[0].outstanding), 60);
});

test('multiple partial payments settle the same month without over-allocation', async () => {
  const f = await fixture({ rent: 100, amount: 40 });
  assert.equal((await getStatus(f.reference)).data.status, 'SUCCEEDED');
  const second = await addAttempt(f.tenantId, f.chargeId, 60);
  assert.equal((await getStatus(second.reference)).data.status, 'SUCCEEDED');
  const rows = await pool.query(`SELECT COALESCE(SUM(a.amount),0) AS allocated,COALESCE(SUM(r.amount),0) AS received
    FROM rent_charges c LEFT JOIN payment_allocations a ON a.rental_invoice_id=c.id
    LEFT JOIN rent_receipts r ON r.payment_allocation_id=a.id WHERE c.id=$1`, [f.chargeId]);
  assert.equal(Number(rows.rows[0].allocated), 100);
  assert.equal(Number(rows.rows[0].received), 100);
  const balance = await pool.query(`SELECT c.expected_amount-c.opening_balance-COALESCE(SUM(r.amount),0) AS due FROM rent_charges c
    LEFT JOIN rent_receipts r ON r.charge_id=c.id AND r.reversed_at IS NULL WHERE c.id=$1 GROUP BY c.id`, [f.chargeId]);
  assert.equal(Number(balance.rows[0].due), 0);
  await assertPosting(f.reference, f.attemptId, 40, 1);
  await assertPosting(second.reference, second.attemptId, 60, 1);
});

test('advance payment allocates two or four full months in order', async t => {
  for (const months of [2, 4]) {
    await t.test(`${months} months`, async () => {
      const f = await fixture({ rent: 100, amount: months * 100 });
      assert.equal((await getStatus(f.reference)).data.status, 'SUCCEEDED');
      await assertPosting(f.reference, f.attemptId, months * 100, months);
      const allocations = await pool.query(`SELECT c.month,a.amount FROM payment_allocations a JOIN rent_charges c ON c.id=a.rental_invoice_id
        WHERE a.payment_attempt_id=$1 ORDER BY c.month`, [f.attemptId]);
      assert.equal(allocations.rows.length, months);
      assert.deepEqual(allocations.rows.map(row => Number(row.amount)), Array(months).fill(100));
      assert.equal(allocations.rows[0].month, currentPeriod());
      for (let i = 1; i < allocations.rows.length; i++) assert.equal(allocations.rows[i].month, monthAfter(allocations.rows[i - 1].month));
    });
  }
});

test('payment clears historical arrears before covering current and future rent', async () => {
  const f = await fixture({ rent: 100, amount: 230, arrears: 30 });
  assert.equal((await getStatus(f.reference)).data.status, 'SUCCEEDED');
  await assertPosting(f.reference, f.attemptId, 230, 3);
  const allocations = await pool.query(`SELECT c.month,a.amount FROM payment_allocations a JOIN rent_charges c ON c.id=a.rental_invoice_id
    WHERE a.payment_attempt_id=$1 ORDER BY c.month`, [f.attemptId]);
  assert.deepEqual(allocations.rows.map(row => Number(row.amount)), [30, 100, 100]);
  assert.deepEqual(allocations.rows.map(row => row.month), [monthBefore(currentPeriod()), currentPeriod(), monthAfter(currentPeriod())]);
});

test('fully paid tenant can still request and preview advance rent', async () => {
  const f = await fixture({ rent: 100, amount: 100 });
  assert.equal((await getStatus(f.reference)).data.status, 'SUCCEEDED');
  const lookup = await lookupService.lookup(`265${f.phone.slice(1)}`);
  assert.ok(lookup && lookup.lookup_token);
  assert.equal(lookup.rental.outstanding_balance, '0.00');
  const quote = await paymentInitiationService.quote(lookup.lookup_token, 100);
  assert.equal(quote.payment_type, 'ADVANCE');
  assert.equal(quote.allocation_preview.length, 1);
  assert.equal(Number(quote.allocation_preview[0].amount), 100);
  assert.notEqual(quote.allocation_preview[0].period, currentPeriod());
  assert.equal(lookup.payment_history.some((payment: any) => Number(payment.amount) === 100), true);
});

test('checkout initiation sends the requested custom amount to PayChangu', async () => {
  const f = await fixture({ rent: 100, amount: 25 });
  await pool.query('DELETE FROM payment_attempts WHERE id=$1', [f.attemptId]);
  const lookup = await lookupService.lookup(`265${f.phone.slice(1)}`);
  assert.ok(lookup && lookup.lookup_token);
  const originalCheckout = payChangu.createCheckout;
  let sentAmount = '';
  (payChangu as any).createCheckout = async (input: { amount: string }) => { sentAmount = input.amount; return 'https://checkout.invalid/test'; };
  try {
    const initiated = await paymentInitiationService.initiate(lookup.lookup_token, '40.00');
    assert.equal(sentAmount, '40.00');
    const attempt = await pool.query('SELECT amount,status FROM payment_attempts WHERE reference=$1', [initiated.reference]);
    assert.equal(Number(attempt.rows[0].amount), 40);
    assert.equal(attempt.rows[0].status, 'PENDING');
  } finally { (payChangu as any).createCheckout = originalCheckout; }
});

test('public quote rejects zero, negative, and malformed payment values', async () => {
  const f = await fixture({ rent: 100, amount: 100 });
  const lookup = await lookupService.lookup(`265${f.phone.slice(1)}`);
  assert.ok(lookup && lookup.lookup_token);
  for (const invalid of [0, -1, 'NaN', '1.001']) {
    await assert.rejects(() => paymentInitiationService.quote(lookup.lookup_token, invalid), /Invalid payment amount|Invalid monetary amount|Payment amount must be greater than zero/);
  }
});

test('concurrent payments for one tenant serialize and allocate to next month instead of exceeding rent', async () => {
  const f = await fixture({ rent: 100, amount: 100 });
  const second = await addAttempt(f.tenantId, f.chargeId, 100);
  const serviceA = new PaymentVerificationService(), serviceB = new PaymentVerificationService();
  const results = await Promise.all([serviceA.verifyAndPost(f.reference), serviceB.verifyAndPost(second.reference)]);
  assert.deepEqual(results.sort(), ['succeeded', 'succeeded']);
  const allocations = await pool.query(`SELECT c.month,SUM(a.amount) AS amount FROM payment_allocations a
    JOIN rent_charges c ON c.id=a.rental_invoice_id WHERE c.tenant_id=$1 GROUP BY c.month ORDER BY c.month`, [f.tenantId]);
  assert.deepEqual(allocations.rows.map(row => Number(row.amount)), [100, 100]);
  assert.equal(new Set(allocations.rows.map(row => row.month)).size, 2);
  await assertPosting(f.reference, f.attemptId, 100, 1);
  await assertPosting(second.reference, second.attemptId, 100, 1);
});

test('configured provider overpayment is recorded and allocated as the verified amount', async () => {
  const f = await fixture({ rent: 100, amount: 100 });
  const originalSetting = config.allowOverpayment;
  config.allowOverpayment = true;
  providerResults.set(f.reference, providerResult(f.reference, { amount: '250.00' }));
  try {
    const status = await getStatus(f.reference);
    assert.equal(status.data.status, 'SUCCEEDED');
    assert.equal(Number(status.data.amount), 250);
    assert.equal(Number((await pool.query('SELECT amount FROM payment_attempts WHERE id=$1', [f.attemptId])).rows[0].amount), 100);
    assert.equal(Number((await pool.query('SELECT verified_amount FROM payment_attempts WHERE id=$1', [f.attemptId])).rows[0].verified_amount), 250);
    await assertPosting(f.reference, f.attemptId, 250, 3);
  } finally { config.allowOverpayment = originalSetting; }
});
