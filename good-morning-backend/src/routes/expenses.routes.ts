import { Router } from 'express';
import { randomUUID } from 'crypto';
import { pool } from '../db/pool';
import { requireAuth, requireSection } from '../middleware/auth';
import { allowedBusinesses, type Business } from '../types';
import { claimRequest, check, date, method, number, route, text, transaction } from '../utils/http';
import { sharedExpenseTargets, splitExpenseAmount } from '../services/expenseSplit';
const router = Router();
router.use(requireAuth, requireSection('expenses'));
router.get('/', route(async (req, res) => {
    const businesses = allowedBusinesses(req.user!.role);
    const from = date(req.query.from), to = date(req.query.to);
    check(from <= to, 'Start date must be before end date.');
    const result = await pool.query('SELECT * FROM expenses WHERE business=ANY($1::text[]) AND date BETWEEN $2 AND $3 ORDER BY date DESC,created_at DESC', [businesses, from, to]);
    res.json({ expenses: result.rows, businesses });
}));
router.post('/', route(async (req, res) => {
    const b = req.body;
    const allowed = allowedBusinesses(req.user!.role);
    const shared = b.business === 'ALL';
    // "ALL" is input only: it becomes one stored row per target business and is never written to expenses.business.
    const targets: Business[] = shared ? sharedExpenseTargets(allowed) : [b.business];
    check(!shared || targets.length > 1, 'You can only share an expense when you manage more than one business.', 403);
    for (const business of targets)
        check(allowed.includes(business), 'You cannot record expenses for this business.', 403);
    check(b.business !== 'RESTAURANT', 'Choose Upper Restaurant or Lower Restaurant for new expenses.');
    const description = text(b.description, 'Description'), amount = number(b.amount, 'Amount', 0.01), day = date(b.date), paymentMethod = method(b.paymentMethod);
    const baseNotes = typeof b.notes === 'string' ? b.notes.slice(0, 2000) : '';
    const notes = shared ? `${baseNotes} (shared expense: All businesses)`.trim() : baseNotes;
    const shares = splitExpenseAmount(amount, targets.length);
    const groupId = shared ? randomUUID() : null;
    await transaction(async (db) => {
        if (!await claimRequest(db, b.requestId, req.user!.id, `expense:${shared ? 'ALL' : b.business}`))
            return;
        for (const [index, business] of targets.entries())
            await db.query('INSERT INTO expenses(description,amount,business,date,payment_method,notes,expense_group_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
                description, shares[index], business, day, paymentMethod, notes, groupId
            ]);
    });
    res.json({ ok: true });
}));
export default router;
