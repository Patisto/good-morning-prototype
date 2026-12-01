import assert from 'node:assert/strict';
import { test } from 'node:test';

test('Malawi phone variants normalize to one canonical form', async () => {
  const { normalizeMalawiPhone } = await import('../src/services/phone');
  assert.equal(normalizeMalawiPhone('0999 123 456'), '265999123456');
  assert.equal(normalizeMalawiPhone('+265-999-123-456'), '265999123456');
  assert.equal(normalizeMalawiPhone('265999123456'), '265999123456');
  assert.throws(() => normalizeMalawiPhone('12345'));
});

test('PayChangu webhook signature uses raw-body HMAC SHA-256', async () => {
  process.env.PAYCHANGU_WEBHOOK_SECRET = 'unit-test-webhook-secret';
  const crypto = await import('node:crypto');
  const { PayChanguService } = await import('../src/services/paychangu');
  const raw = Buffer.from('{"status":"success","reference":"GM-test"}');
  const signature = crypto.createHmac('sha256', process.env.PAYCHANGU_WEBHOOK_SECRET).update(raw).digest('hex');
  const client = new PayChanguService();
  assert.equal(client.validWebhookSignature(raw, signature), true);
  assert.equal(client.validWebhookSignature(raw, `${signature}x`), false);
  assert.equal(client.validWebhookSignature(Buffer.from('{}'), signature), false);
});

test('concurrent status checks share one provider verification and preserve pending on provider failure', async () => {
  const { pool } = await import('../src/db/pool');
  const { payChangu } = await import('../src/services/paychangu');
  const { PaymentVerificationService } = await import('../src/services/payment');
  const originalQuery = pool.query;
  const originalVerify = payChangu.verify;
  let providerCalls = 0;
  (pool as any).query = async () => ({ rowCount: 1, rows: [{
    id: 'attempt-id', reference: 'GM-concurrent-test', amount: '25.00', currency: 'MWK', status: 'PENDING',
  }] });
  (payChangu as any).verify = async () => {
    providerCalls += 1;
    await new Promise(resolve => setTimeout(resolve, 10));
    throw new Error('temporary provider outage');
  };
  try {
    const service = new PaymentVerificationService();
    const results = await Promise.all([
      service.verifyAndPost('GM-concurrent-test'),
      service.verifyAndPost('GM-concurrent-test'),
    ]);
    assert.deepEqual(results, ['verification_deferred', 'verification_deferred']);
    assert.equal(providerCalls, 1);
  } finally {
    (pool as any).query = originalQuery;
    (payChangu as any).verify = originalVerify;
  }
});

// The repository currently has no isolated PostgreSQL integration-test harness. Keep
// database-dependent lifecycle coverage explicit rather than implying that unit tests
// exercise SQL locking, webhook ordering, or payment posting.
