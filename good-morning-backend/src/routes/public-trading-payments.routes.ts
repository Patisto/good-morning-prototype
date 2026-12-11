import { Router } from 'express';
import { config } from '../config';
import { pool } from '../db/pool';
import { publicRateLimit } from '../middleware/publicRateLimit';
import { check, route } from '../utils/http';
import { groceryPaymentService } from '../services/groceryPayment';
import { restaurantPaymentService } from '../services/restaurantPayment';

const router = Router();
router.get('/:reference/status', publicRateLimit('trading-payment-status', config.rateLimitStatus), route(async (req, res) => {
  const reference = req.params.reference;
  let result: string;
  let payment;
  if (reference.startsWith('GMS-')) {
    result = await groceryPaymentService.verifyAndPost(reference);
    payment = await pool.query('SELECT reference,amount,currency,status,paid_at,failure_reason FROM grocery_payment_attempts WHERE reference=$1', [reference]);
  } else if (reference.startsWith('GMR-')) {
    result = await restaurantPaymentService.verifyAndPost(reference);
    payment = await pool.query('SELECT reference,amount,currency,status,paid_at,failure_reason FROM restaurant_payment_attempts WHERE reference=$1', [reference]);
  } else {
    return res.status(404).json({ error: 'Payment not found.' });
  }
  check(payment.rowCount, 'Payment not found.', 404);
  return res.json({ ...payment.rows[0], verification: result });
}));

export default router;
