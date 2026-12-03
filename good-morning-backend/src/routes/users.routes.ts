import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool } from '../db/pool';
import { requireAuth } from '../middleware/auth';
import { check, route, text } from '../utils/http';
import { getPaymentNotificationRecipients, sendPaymentNotificationTest } from '../services/paymentNotifications';
const roles = ['OWNER', 'ADMINISTRATOR', 'SUPER_MANAGER', 'HOSTEL_MANAGER', 'RESTAURANT_MANAGER', 'RESTAURANT_CASHIER', 'GROCERY_MANAGER', 'GROCERY_CASHIER', 'ACCOUNTANT', 'SYSTEM_ADMINISTRATOR'];
const router = Router();
router.use(requireAuth, (req, res, next) => {
    if (!['OWNER', 'ADMINISTRATOR', 'SYSTEM_ADMINISTRATOR'].includes(req.user!.role))
        return res.status(403).json({ error: 'Administrator access required.' });
    next();
});
router.get('/', route(async (_req, res) => {
    const result = await pool.query('SELECT id,name,email,role,active FROM users ORDER BY name');
    res.json({ users: result.rows, roles });
}));
router.get('/notification-emails', route(async (_req, res) => {
    const saved = await pool.query<{ recipients: string[] }>(
        'SELECT recipients FROM payment_notification_settings WHERE id=true'
    );
    res.json({
        emails: saved.rowCount ? saved.rows[0].recipients : await getPaymentNotificationRecipients(),
        saved: Boolean(saved.rowCount),
    });
}));
router.put('/notification-emails', route(async (req, res) => {
    const emails = req.body?.emails;
    check(Array.isArray(emails), 'Email recipients must be a list.');
    check(emails.length >= 1, 'Add at least one notification email address.');
    check(emails.length <= 3, 'You can add up to three notification email addresses.');
    const normalized = emails.map((email: unknown) => {
        check(typeof email === 'string', 'Each recipient must be an email address.');
        return text(email, 'Email address').toLowerCase();
    });
    check(normalized.every((email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)), 'Enter valid email addresses.');
    check(new Set(normalized).size === normalized.length, 'Remove duplicate email addresses.');
    await pool.query(`INSERT INTO payment_notification_settings(id,recipients,updated_at)
        VALUES(true,$1::text[],now())
        ON CONFLICT(id) DO UPDATE SET recipients=EXCLUDED.recipients,updated_at=now()`, [normalized]);
    res.json({ ok: true, emails: normalized });
}));
router.post('/notification-emails/test', route(async (_req, res) => {
    const results = await sendPaymentNotificationTest();
    res.json({ results, configured: results.length > 0 });
}));
router.post('/', route(async (req, res) => {
    const b = req.body, name = text(b.name, 'Name'), email = text(b.email, 'Email').toLowerCase();
    check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email address.');
    check(roles.includes(b.role), 'Select a valid role.');
    check(b.id !== req.user!.id, 'Use another administrator to change your own account.');
    check(typeof b.active === 'boolean', 'Active must be true or false.');
    const password = b.password ? text(b.password, 'Password') : '';
    check((b.id && !password) || password.length >= 12, 'A new password must have at least 12 characters.');
    const hash = password ? await bcrypt.hash(password, 12) : null;
    if (b.id) {
        const result = await pool.query('UPDATE users SET name=$2,email=$3,role=$4,active=$5,password_hash=COALESCE($6,password_hash),updated_at=now() WHERE id=$1 RETURNING id', [b.id, name, email, b.role, b.active, hash]);
        check(result.rowCount, 'User not found.', 404);
    }
    else {
        await pool.query('INSERT INTO users(name,email,role,active,password_hash) VALUES ($1,$2,$3,$4,$5)', [name, email, b.role, b.active, hash]);
    }
    res.json({ ok: true });
}));
export default router;
