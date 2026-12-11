import { pool } from '../db/pool';
import { config } from '../config';
import { paymentVerificationService } from './payment';
import { groceryPaymentService } from './groceryPayment';
import { restaurantPaymentService } from './restaurantPayment';
export async function reconcile(reference?: string) {
  const outcomes: Record<string, string> = {};
  const [rent, grocery, restaurant] = await Promise.all([
    pool.query(`SELECT reference FROM payment_attempts WHERE status IN ('PENDING','PROCESSING') AND ($1::text IS NULL OR reference=$1) ORDER BY created_at LIMIT 100`, [reference || null]),
    pool.query(`SELECT reference FROM grocery_payment_attempts WHERE status IN ('PENDING','PROCESSING') AND ($1::text IS NULL OR reference=$1) ORDER BY created_at LIMIT 100`, [reference || null]),
    pool.query(`SELECT reference FROM restaurant_payment_attempts WHERE status IN ('PENDING','PROCESSING') AND ($1::text IS NULL OR reference=$1) ORDER BY created_at LIMIT 100`, [reference || null]),
  ]);
  for (const row of rent.rows) outcomes[row.reference] = await paymentVerificationService.verifyAndPost(row.reference);
  for (const row of grocery.rows) outcomes[row.reference] = await groceryPaymentService.verifyAndPost(row.reference);
  for (const row of restaurant.rows) outcomes[row.reference] = await restaurantPaymentService.verifyAndPost(row.reference);
  await pool.query("UPDATE payment_attempts SET status='EXPIRED',failure_reason='Payment window expired',updated_at=now() WHERE status IN ('PENDING','PROCESSING') AND expires_at<now()");
  return outcomes;
}
export function startReconciliationScheduler() {
  if (!config.paychanguConfigured) {
    console.warn('PayChangu reconciliation is disabled until payment settings are configured.');
    return;
  }
  console.log(`PayChangu reconciliation enabled for hostel, grocery, and restaurant (every ${config.reconcileIntervalMinutes} minutes).`);
  setInterval(() => reconcile().catch(error => console.error('Payment reconciliation failed', error)), config.reconcileIntervalMinutes * 60000).unref();
}
