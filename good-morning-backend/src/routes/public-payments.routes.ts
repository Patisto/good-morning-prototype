import { Router } from 'express';
import { config } from '../config';
import { pool } from '../db/pool';
import { publicRateLimit } from '../middleware/publicRateLimit';
import { check, route } from '../utils/http';
import { normalizeMalawiPhone } from '../services/phone';
import { lookupService, paymentInitiationService, paymentVerificationService } from '../services/payment';
import { rentAccount } from '../services/rent';
import { rentPaymentSchedule } from '../services/rentPaymentAllocation';
const router = Router();

router.post('/lookup', publicRateLimit('lookup-ip', config.rateLimitLookup), publicRateLimit('lookup-phone', config.rateLimitLookup, req => { try { return normalizeMalawiPhone(req.body?.phone_number); } catch { return 'invalid'; } }), route(async (req, res) => {
  const phone = normalizeMalawiPhone(req.body?.phone_number); const result = await lookupService.lookup(phone);
  if (!result) return res.status(200).json({ error: 'We could not find a payable rental account. Please contact the hostel office.' });
  res.json(result);
}));

router.post('/initiate', publicRateLimit('initiate', config.rateLimitInitiate), route(async (req, res) => {
  check(typeof req.body?.lookup_token === 'string' && (typeof req.body?.amount === 'number' || typeof req.body?.amount === 'string'), 'Invalid payment request.');
  const result = await paymentInitiationService.initiate(req.body.lookup_token, req.body.amount, req.ip); res.json(result);
}));

router.post('/quote', publicRateLimit('rent-payment-quote', config.rateLimitStatus), route(async (req, res) => {
  check(typeof req.body?.lookup_token === 'string' && (typeof req.body?.amount === 'number' || typeof req.body?.amount === 'string'), 'Invalid payment quote request.');
  res.json(await paymentInitiationService.quote(req.body.lookup_token, req.body.amount));
}));

router.get('/status/:reference', publicRateLimit('status', config.rateLimitStatus), route(async (req, res) => {
  console.info('PayChangu payment status requested', { reference: req.params.reference, correlationId: req.get('x-request-id') || null });
  const result = await pool.query(`SELECT p.id,p.student_id,p.status,p.amount,p.currency,c.month AS period,p.reference,p.provider_transaction_id,p.paid_at,p.created_at
    FROM payment_attempts p JOIN rent_charges c ON c.id=p.rental_invoice_id WHERE p.reference=$1`, [req.params.reference]);
  check(result.rowCount, 'Payment not found.', 404); const p = result.rows[0];
  let verification = 'not_required';
  if (['PENDING', 'PROCESSING'].includes(p.status)) {
    verification = await paymentVerificationService.verifyAndPost(p.reference);
  }
  const latest = await pool.query(`SELECT status,COALESCE(verified_amount,amount) AS amount,currency, (SELECT month FROM rent_charges WHERE id=rental_invoice_id) AS period, reference AS transaction_reference,paid_at FROM payment_attempts WHERE reference=$1`, [p.reference]);
  const allocations = await pool.query(`SELECT c.month AS period,a.amount FROM payment_allocations a
    JOIN rent_charges c ON c.id=a.rental_invoice_id WHERE a.payment_attempt_id=(SELECT id FROM payment_attempts WHERE reference=$1)
    ORDER BY c.month`, [p.reference]);
  const account = await rentAccount(pool, p.student_id, p.period);
  const [schedule, history] = await Promise.all([
    rentPaymentSchedule(pool, p.student_id, p.period),
    pool.query(`SELECT r.payment_date,r.amount,r.payment_method,c.month AS period,p.reference
      FROM rent_receipts r JOIN rent_charges c ON c.id=r.charge_id LEFT JOIN payment_attempts p ON p.id=r.payment_attempt_id
      WHERE c.tenant_id=$1 AND r.reversed_at IS NULL ORDER BY r.payment_date DESC,r.created_at DESC LIMIT 50`, [p.student_id]),
  ]);
  const outstanding = Math.max(Number(account.expectedAmount) - Number(account.openingBalance) - Number(account.amountPaid), 0);
  console.info('PayChangu payment status returned', { reference: p.reference, status: latest.rows[0].status, verification, correlationId: req.get('x-request-id') || null });
  res.json({ ...latest.rows[0], verification, allocations: allocations.rows, rental_summary: { monthly_rent: account.expectedAmount, amount_paid: account.amountPaid, outstanding_balance: outstanding, schedule }, payment_history: history.rows });
}));
export default router;
