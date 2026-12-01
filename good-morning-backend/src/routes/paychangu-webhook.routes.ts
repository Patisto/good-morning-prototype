import { Router } from 'express';
import crypto from 'crypto';
import { pool } from '../db/pool';
import { payChangu } from '../services/paychangu';
import { paymentVerificationService } from '../services/payment';
import { groceryPaymentService } from '../services/groceryPayment';
import { restaurantPaymentService } from '../services/restaurantPayment';
import { config } from '../config';
const router = Router();
router.get('/', async (req, res, next) => {
  try {
    const reference = typeof req.query.tx_ref === 'string' ? req.query.tx_ref
      : typeof req.query.reference === 'string' ? req.query.reference
        : typeof req.query.ref === 'string' ? req.query.ref : '';
    if (!reference) return res.status(400).send('Missing PayChangu transaction reference.');

    const grocery = await pool.query('SELECT reference FROM grocery_payment_attempts WHERE reference=$1 OR charge_id=$1', [reference]);
    let verify: (() => Promise<string>) | null = null;
    if (grocery.rows[0]) verify = () => groceryPaymentService.verifyAndPost(grocery.rows[0].reference);
    else {
      const restaurant = await pool.query('SELECT reference FROM restaurant_payment_attempts WHERE reference=$1 OR charge_id=$1', [reference]);
      if (restaurant.rows[0]) verify = () => restaurantPaymentService.verifyAndPost(restaurant.rows[0].reference);
      else {
        const rent = await pool.query('SELECT reference FROM payment_attempts WHERE reference=$1', [reference]);
        if (!rent.rows[0]) return res.status(404).send('PayChangu transaction not found.');
        verify = () => paymentVerificationService.verifyAndPost(rent.rows[0].reference);
      }
    }

    const returnUrl = new URL(config.paychanguReturnUrl);
    returnUrl.searchParams.set('ref', reference);
    // PayChangu uses callback_url as the customer's successful redirect. Do not
    // hold that browser request open while making a second network request to
    // PayChangu; the return page polls our API and webhook/reconciliation verify
    // the payment independently.
    res.redirect(303, returnUrl.toString());
    if (verify) void verify().catch(error => console.error('PayChangu callback verification deferred', {
      reference,
      reason: error instanceof Error ? error.message : String(error),
    }));
  } catch (error) { return next(error); }
});
router.post('/', async (req, res, next) => {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    const signature = req.get('Signature') || req.get('signature') || undefined;
    const valid = payChangu.validWebhookSignature(raw, signature); const hash = crypto.createHash('sha256').update(raw).digest('hex');
    let payload: any = {}; try { payload = JSON.parse(raw.toString('utf8')); } catch { /* event is still auditable */ }
    const reference = typeof payload.tx_ref === 'string' ? payload.tx_ref : (typeof payload.reference === 'string' ? payload.reference : null);
    const chargeId = typeof payload.charge_id === 'string' ? payload.charge_id : null;
    const eventId = chargeId;
    const auditPayload = { event_type: payload.event_type, tx_ref: payload.tx_ref, reference: payload.reference, charge_id: payload.charge_id, status: payload.status, amount: payload.amount, currency: payload.currency };
    const paymentKey = chargeId || reference;
    const grocery = paymentKey ? await pool.query('SELECT id,reference FROM grocery_payment_attempts WHERE charge_id=$1 OR reference=$1', [paymentKey]) : { rows: [] as any[] };
    if (grocery.rows[0]) {
      await pool.query(`INSERT INTO grocery_payment_events(grocery_payment_attempt_id,provider_event_id,event_type,payload_hash,payload,signature_valid)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [grocery.rows[0].id, eventId, String(payload.event_type || 'unknown'), hash, JSON.stringify(auditPayload), valid]);
      if (!valid) return res.status(401).json({ error: 'Invalid webhook signature.' });
      const result = await groceryPaymentService.verifyAndPost(grocery.rows[0].reference);
      await pool.query('UPDATE grocery_payment_events SET processed=true WHERE payload_hash=$1', [hash]);
      return res.json({ received: true, result });
    }
    const restaurant = paymentKey ? await pool.query('SELECT id,reference FROM restaurant_payment_attempts WHERE charge_id=$1 OR reference=$1', [paymentKey]) : { rows: [] as any[] };
    if (restaurant.rows[0]) {
      await pool.query(`INSERT INTO restaurant_payment_events(restaurant_payment_attempt_id,provider_event_id,event_type,payload_hash,payload,signature_valid)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [restaurant.rows[0].id, eventId, String(payload.event_type || 'unknown'), hash, JSON.stringify(auditPayload), valid]);
      if (!valid) return res.status(401).json({ error: 'Invalid webhook signature.' });
      const result = await restaurantPaymentService.verifyAndPost(restaurant.rows[0].reference);
      await pool.query('UPDATE restaurant_payment_events SET processed=true WHERE payload_hash=$1', [hash]);
      return res.json({ received: true, result });
    }
    const attempt = reference ? await pool.query('SELECT id FROM payment_attempts WHERE reference=$1', [reference]) : { rows: [] as any[] };
    await pool.query(`INSERT INTO payment_events(payment_attempt_id,provider_event_id,event_type,payload_hash,raw_payload,signature_valid,processed,processing_result)
      VALUES($1,$2,$3,$4,$5,$6,false,$7) ON CONFLICT DO NOTHING`, [attempt.rows[0]?.id || null, eventId, String(payload.event_type || 'unknown'), hash, JSON.stringify(auditPayload), valid, valid ? 'received' : 'invalid_signature']);
    if (!valid) return res.status(401).json({ error: 'Invalid webhook signature.' });
    if (reference) {
      const result = await paymentVerificationService.verifyAndPost(reference, eventId || undefined);
      await pool.query('UPDATE payment_events SET processed=true,processing_result=$2 WHERE payload_hash=$1', [hash, result]);
    }
    return res.sendStatus(200);
  } catch (error) { return next(error); }
});
export default router;
