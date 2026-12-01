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

let pool: (typeof import('../src/db/pool'))['pool'];
let payChangu: (typeof import('../src/services/paychangu'))['payChangu'];
let PaymentVerificationService: (typeof import('../src/services/payment'))['PaymentVerificationService'];
let paymentVerificationService: (typeof import('../src/services/payment'))['paymentVerificationService'];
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

async function fixture() {
  const reference = `GM-IT-${randomUUID()}`;
  const tenant = await pool.query(`INSERT INTO tenants(first_name,last_name,monthly_amount) VALUES('Integration','Tenant',25) RETURNING id`);
  const charge = await pool.query(`INSERT INTO rent_charges(tenant_id,month,expected_amount) VALUES($1,'2026-11',25) RETURNING id`, [tenant.rows[0].id]);
  await pool.query(`INSERT INTO payment_attempts(reference,student_id,rental_invoice_id,amount,currency,status,balance_snapshot,expires_at)
    VALUES($1,$2,$3,25,'MWK','PENDING',25,now()+interval '1 hour')`, [reference, tenant.rows[0].id, charge.rows[0].id]);
  providerResults.set(reference, providerResult(reference));
  return { reference, attemptId: (await pool.query('SELECT id FROM payment_attempts WHERE reference=$1', [reference])).rows[0].id as string };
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

async function assertOnePosting(reference: string, attemptId: string) {
  const attempt = await pool.query('SELECT status,count(*) OVER()::int AS count FROM payment_attempts WHERE reference=$1', [reference]);
  const allocations = await pool.query('SELECT count(*)::int AS count FROM payment_allocations WHERE payment_attempt_id=$1', [attemptId]);
  const receipts = await pool.query('SELECT count(*)::int AS count FROM rent_receipts WHERE payment_attempt_id=$1', [attemptId]);
  assert.equal(attempt.rows[0].status, 'SUCCEEDED');
  assert.equal(attempt.rows[0].count, 1);
  assert.equal(allocations.rows[0].count, 1);
  assert.equal(receipts.rows[0].count, 1);
}

before(async () => {
  ({ pool } = await import('../src/db/pool'));
  ({ payChangu } = await import('../src/services/paychangu'));
  ({ PaymentVerificationService, paymentVerificationService } = await import('../src/services/payment'));
  const { HttpError } = await import('../src/utils/http');
  webhookRouter = (await import('../src/routes/paychangu-webhook.routes')).default;
  publicPaymentRouter = (await import('../src/routes/public-payments.routes')).default;
  originalVerify = payChangu.verify;
  await pool.query(fs.readFileSync(path.join(__dirname, '../src/db/schema.sql'), 'utf8'));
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
  await assertOnePosting(reference, attemptId);
});

test('portal return before webhook and later webhook remain consistent', async () => {
  const { reference, attemptId } = await fixture();
  const status = await getStatus(reference);
  assert.equal(status.data.status, 'SUCCEEDED');
  assert.equal((await postWebhook(reference)).status, 200);
  await assertOnePosting(reference, attemptId);
});

test('duplicate valid webhook notifications do not repeat allocations or receipts', async () => {
  const { reference, attemptId } = await fixture();
  assert.equal((await postWebhook(reference)).status, 200);
  assert.equal((await postWebhook(reference)).status, 200);
  const events = await pool.query('SELECT count(*)::int AS count FROM payment_events WHERE payment_attempt_id=$1', [attemptId]);
  assert.equal(events.rows[0].count, 1);
  await assertOnePosting(reference, attemptId);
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
  await assertOnePosting(reference, attemptId);
});

test('pending provider status can later settle as successful', async () => {
  const { reference, attemptId } = await fixture();
  providerResults.set(reference, providerResult(reference, { status: 'pending' }));
  assert.equal((await getStatus(reference)).data.status, 'PROCESSING');
  providerResults.set(reference, providerResult(reference));
  assert.equal((await getStatus(reference)).data.status, 'SUCCEEDED');
  await assertOnePosting(reference, attemptId);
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
  await assertOnePosting(reference, attemptId);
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
  await assertOnePosting(reference, attemptId);
});

test('already processed transaction does not create downstream financial operations twice', async () => {
  const { reference, attemptId } = await fixture();
  await paymentVerificationService.verifyAndPost(reference);
  await paymentVerificationService.verifyAndPost(reference);
  await postWebhook(reference);
  await assertOnePosting(reference, attemptId);
});
