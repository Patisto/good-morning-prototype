import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './routes/auth.routes';
import hostelRoutes from './routes/hostel.routes';
import restaurantRoutes from './routes/restaurant.routes';
import groceryRoutes from './routes/grocery.routes';
import financeRoutes from './routes/finance.routes';
import expensesRoutes from './routes/expenses.routes';
import usersRoutes from './routes/users.routes';
import reportsRoutes from './routes/reports.routes';
import publicPaymentRoutes from './routes/public-payments.routes';
import publicTradingPaymentRoutes from './routes/public-trading-payments.routes';
import publicHostelRegistrationRoutes from './routes/public-hostel-registration.routes';
import paychanguWebhookRoutes from './routes/paychangu-webhook.routes';
import { startReconciliationScheduler } from './services/reconciliation';
import { startPaymentNotificationScheduler } from './services/paymentNotifications';
import { config } from './config';
import { HttpError } from './utils/http';
dotenv.config();
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use('/api/webhooks/paychangu', express.raw({ type: 'application/json', limit: '256kb' }), paychanguWebhookRoutes);
const frontendOrigins = new Set<string>();
for (const configured of config.corsOrigins.length ? config.corsOrigins : ['http://localhost:5173']) {
    try {
        const url = new URL(configured.trim());
        frontendOrigins.add(url.origin);
        url.hostname = url.hostname.startsWith('www.') ? url.hostname.slice(4) : `www.${url.hostname}`;
        frontendOrigins.add(url.origin);
    } catch { /* Ignore invalid entries; valid configured origins remain active. */ }
}
app.use(cors({ origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    let normalized = origin;
    try { normalized = new URL(origin).origin; } catch { /* Reject malformed origins below. */ }
    callback(null, frontendOrigins.has(normalized));
} }));
// Internal deployment health probes use loopback HTTP before traffic passes
// through the HTTPS proxy. Keep the probe available while enforcing HTTPS on
// application endpoints.
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.use((req, res, next) => { if (process.env.NODE_ENV === 'production' && req.header('x-forwarded-proto') !== 'https') return res.status(400).json({ error: 'HTTPS is required.' }); next(); });
app.use((_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); next(); });
app.use(express.json());
app.use('/api/public/rental-payments', publicPaymentRoutes);
app.use('/api/public/trading-payments', publicTradingPaymentRoutes);
app.use('/api/public/hostel-registration', publicHostelRegistrationRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/hostel', hostelRoutes);
app.use('/api/restaurant', restaurantRoutes);
app.use('/api/grocery', groceryRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/users', usersRoutes);
// Keep error responses generic — don't leak internals to the client.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof HttpError)
        return res.status(err.status).json({ error: err.message });
    const code = (err as {
        code?: string;
    })?.code;
    if (code === '22P02')
        return res.status(400).json({ error: 'Invalid record identifier or value.' });
    if (code === '23505')
        return res.status(409).json({ error: 'That record already exists.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
});
const port = Number(process.env.PORT ?? 4000);
// Cloud web hosts route traffic to the port they provide at runtime.
app.listen(port, '0.0.0.0', () => {
    console.log(`Good Morning API listening on port ${port}`);
    startReconciliationScheduler();
    startPaymentNotificationScheduler();
});
