import { Router } from 'express';
import { pool } from '../db/pool';
import { requireAuth, requireSection } from '../middleware/auth';
import { allowedBusinesses } from '../types';
import { check, date, route, transaction } from '../utils/http';
const router = Router();
router.use(requireAuth, requireSection('finance'));
router.get('/', route(async (req, res) => {
    const businesses = allowedBusinesses(req.user!.role);
    const from = date(req.query.from), to = date(req.query.to);
    check(from <= to, 'Start date must be before end date.');
    const selected = req.query.business;
    check(!selected || businesses.includes(selected as typeof businesses[number]), 'You cannot view this business.', 403);
    const scope = selected ? [selected] : businesses;
    // Each row represents cash received or spent; rent charges themselves are not income.
    const ledger = `WITH ledger AS (
        SELECT p.id,'HOSTEL'::text AS business,p.payment_date AS date,'INCOME'::text AS kind,p.amount,
            t.first_name || ' ' || t.last_name || ' · Rent ' || c.month AS description,p.payment_method,''::text AS notes,p.created_at
        FROM rent_receipts p JOIN rent_charges c ON c.id=p.charge_id JOIN tenants t ON t.id=c.tenant_id WHERE p.reversed_at IS NULL
        UNION ALL SELECT s.id,s.business,s.date,CASE WHEN s.payment_method IN ('CREDIT','STAFF_MEAL') THEN 'CREDIT' ELSE 'INCOME' END,
            CASE WHEN s.payment_method IN ('CREDIT','STAFF_MEAL') THEN GREATEST(s.total-COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0),0) ELSE s.total END,
            'Sale · ' || COALESCE(s.credit_customer,st.name) || CASE WHEN s.credit_customer IS NOT NULL OR st.name IS NOT NULL THEN ' · ' ELSE '' END || COALESCE(s.cashier,'Unknown cashier'),s.payment_method,'',s.created_at
        FROM sales s LEFT JOIN restaurant_staff st ON st.id=s.restaurant_staff_id WHERE s.status='COMPLETED' AND s.payment_method<>'MEAL_CARD'
          AND (s.payment_method NOT IN ('CREDIT','STAFF_MEAL') OR s.total>COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0))
        UNION ALL SELECT cr.id,cr.business,cr.payment_date,'INCOME',cr.amount,'Credit repayment · ' || COALESCE(s.credit_customer,st.name,'Customer'),cr.payment_method,'',cr.created_at
        FROM trading_credit_receipts cr JOIN sales s ON s.id=cr.sale_id LEFT JOIN restaurant_staff st ON st.id=s.restaurant_staff_id
        UNION ALL SELECT f.id,f.business,f.date,'INCOME',f.amount,'Meal card prepaid · ' || c.customer_name,'MEAL_CARD','',f.created_at
        FROM restaurant_meal_card_funding f JOIN restaurant_meal_cards c ON c.id=f.meal_card_id
        UNION ALL SELECT e.id,e.business,e.date,'EXPENSE',e.amount,e.description,e.payment_method,COALESCE(e.notes,''),e.created_at FROM expenses e
    )`;
    const args = [scope, from, to];
    const [summary, entries] = await Promise.all([
        pool.query(`${ledger} SELECT business,COALESCE(SUM(amount) FILTER (WHERE kind='INCOME'),0) AS income,
            COALESCE(SUM(amount) FILTER (WHERE kind='EXPENSE'),0) AS expenses,COALESCE(SUM(amount) FILTER (WHERE kind='CREDIT'),0) AS credit,COUNT(*)::int AS count
            FROM ledger WHERE business=ANY($1::text[]) AND date BETWEEN $2 AND $3 GROUP BY business`, args),
        pool.query(`${ledger} SELECT * FROM ledger WHERE business=ANY($1::text[]) AND date BETWEEN $2 AND $3
            ORDER BY date DESC,created_at DESC,id DESC LIMIT 200`, args),
    ]);
    res.json({ businesses, summary: summary.rows, entries: entries.rows });
}));
router.get('/payment-attempts/:reference', route(async (req, res) => {
    const result = await pool.query(`SELECT p.reference,p.provider,p.provider_transaction_id,p.status,p.amount,p.currency,p.created_at,p.paid_at,
      t.id AS student_id,t.first_name,t.last_name,c.month AS period,COALESCE(json_agg(e ORDER BY e.received_at) FILTER (WHERE e.id IS NOT NULL),'[]') AS events
      FROM payment_attempts p JOIN tenants t ON t.id=p.student_id JOIN rent_charges c ON c.id=p.rental_invoice_id LEFT JOIN payment_events e ON e.payment_attempt_id=p.id
      WHERE p.reference=$1 GROUP BY p.id,t.id,c.month`, [req.params.reference]);
    check(result.rowCount, 'Payment not found.', 404); res.json(result.rows[0]);
}));
router.post('/transactions/erase', route(async (req, res) => {
    const role = req.user!.role;
    const mayErase = ['OWNER','ADMINISTRATOR','SUPER_MANAGER','HOSTEL_MANAGER','RESTAURANT_MANAGER','GROCERY_MANAGER'].includes(role);
    check(mayErase, 'Manager access is required to erase transactions.', 403);
    const configuredKey = process.env.SALE_ERASE_KEY;
    check(!!configuredKey && typeof req.body.key === 'string' && req.body.key === configuredKey, 'The manager erase key is missing or incorrect.', 403);
    const businesses = allowedBusinesses(role);
    const from = date(req.body.from), to = date(req.body.to);
    check(from <= to, 'Start date must be before end date.');
    const selected = req.body.business;
    check(!selected || businesses.includes(selected), 'You cannot erase transactions for this business.', 403);
    const scope = selected ? [selected] : businesses;
    const deleted = await transaction(async db => {
        await db.query(`UPDATE restaurant_meal_cards c SET balance=c.balance+sales.amount FROM (
            SELECT meal_card_id,SUM(total) AS amount FROM sales WHERE payment_method='MEAL_CARD' AND meal_card_id IS NOT NULL AND business=ANY($1::text[]) AND date BETWEEN $2 AND $3 GROUP BY meal_card_id
        ) sales WHERE c.id=sales.meal_card_id`, [scope, from, to]);
        const creditReceipts = await db.query('DELETE FROM trading_credit_receipts WHERE business=ANY($1::text[]) AND payment_date BETWEEN $2 AND $3', [scope, from, to]);
        const sales = await db.query("DELETE FROM sales WHERE status='COMPLETED' AND business=ANY($1::text[]) AND date BETWEEN $2 AND $3", [scope, from, to]);
        const expenses = await db.query('DELETE FROM expenses WHERE business=ANY($1::text[]) AND date BETWEEN $2 AND $3', [scope, from, to]);
        let hostelReceiptCount = 0;
        if (scope.includes('HOSTEL')) {
            const receipts = await db.query<{ legacy_payment_id: string | null }>('DELETE FROM rent_receipts WHERE payment_date BETWEEN $1 AND $2 AND reversed_at IS NULL RETURNING legacy_payment_id', [from, to]);
            hostelReceiptCount = receipts.rowCount ?? 0;
            const legacyIds = receipts.rows.map(receipt => receipt.legacy_payment_id).filter((id): id is string => !!id);
            if (legacyIds.length) await db.query('DELETE FROM hostel_payments WHERE id=ANY($1::uuid[])', [legacyIds]);
        }
        return { sales: sales.rowCount ?? 0, creditReceipts: creditReceipts.rowCount ?? 0, expenses: expenses.rowCount ?? 0, hostelReceipts: hostelReceiptCount };
    });
    res.json({ ok: true, deleted });
}));
export default router;
