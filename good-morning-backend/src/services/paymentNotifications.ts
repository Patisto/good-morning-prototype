import { pool } from '../db/pool';
import { sendEmail } from './email';

export type PaymentNotification = {
    business: string;
    amount: number;
    paymentMethod: string;
    paymentDate: string;
    reference: string;
    details: string;
    payer?: string;
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));
const formatAmount = (amount: number) => new Intl.NumberFormat('en-MW', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);

function paymentEmail(payment: PaymentNotification) {
    const rows: [string, string][] = [
        ['Business', payment.business],
        ['Amount received', `MWK ${formatAmount(payment.amount)}`],
        ['Payment method', payment.paymentMethod.replace(/_/g, ' ')],
        ['Payment date', payment.paymentDate],
        ...(payment.payer ? [['Paid by', payment.payer] as [string, string]] : []),
        ['Details', payment.details],
        ['Reference', payment.reference],
    ];
    const text = [
        'GOOD MORNING',
        'PAYMENT RECEIVED',
        '',
        'Hello Manager,',
        '',
        'A payment has been successfully recorded in the Good Morning system. The transaction summary is below.',
        '',
        ...rows.map(([label, value]) => `${label}: ${value}`),
        '',
        'This is an automated notification. Please sign in to Good Morning if you need to review the transaction.',
        '',
        'Regards,',
        'Good Morning System',
    ].join('\n');
    const htmlRows = rows.map(([label, value]) => `<tr>
        <th align="left" style="padding:10px 12px;border-bottom:1px solid #e5e7eb;color:#475569;font-size:13px;font-weight:600;">${escapeHtml(label)}</th>
        <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;color:#0f172a;font-size:14px;">${escapeHtml(value)}</td>
    </tr>`).join('');
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">A payment has been recorded in Good Morning.</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        <tr><td style="background:#0f766e;padding:22px 28px;color:#ffffff;font-size:20px;font-weight:700;">Good Morning</td></tr>
        <tr><td style="padding:28px;">
          <p style="margin:0 0 8px;color:#0f766e;font-size:12px;font-weight:700;letter-spacing:1px;">PAYMENT RECEIVED</p>
          <h1 style="margin:0 0 14px;font-size:24px;line-height:1.3;">A payment has been recorded</h1>
          <p style="margin:0 0 22px;color:#475569;font-size:15px;line-height:1.6;">Hello Manager, a payment has been successfully recorded in the Good Morning system. Here is the transaction summary.</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e5e7eb;border-collapse:collapse;">${htmlRows}</table>
          <p style="margin:22px 0 0;color:#475569;font-size:14px;line-height:1.6;">Please sign in to Good Morning if you need to review the transaction.</p>
        </td></tr>
        <tr><td style="background:#f8fafc;padding:18px 28px;color:#64748b;font-size:12px;line-height:1.5;">This is an automated notification. Please do not reply.<br>Good Morning System</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
    return { text, html };
}

const retryIntervalMs = 10 * 60 * 1000;
const claimLeaseMs = 5 * 60 * 1000;
const maxBatchSize = 20;

/** Deliver due notifications with a lease so concurrent API instances don't send the same row. */
export async function processPaymentNotificationOutbox(): Promise<void> {
    const claim = await pool.query(`WITH due AS (
        SELECT id FROM email_outbox
        WHERE (status='PENDING' AND next_attempt_at <= now())
           OR (status='SENDING' AND locked_until <= now())
        ORDER BY next_attempt_at, created_at
        FOR UPDATE SKIP LOCKED
        LIMIT $1
    )
    UPDATE email_outbox AS outbox
       SET status='SENDING', attempt_count=attempt_count+1,
           locked_until=now()+($2::text || ' milliseconds')::interval
      FROM due
     WHERE outbox.id=due.id
    RETURNING outbox.id,outbox.recipient,outbox.subject,outbox.text_body,outbox.html_body`, [maxBatchSize, claimLeaseMs]);

    for (const item of claim.rows) {
        try {
            await sendEmail({ to: item.recipient, subject: item.subject, text: item.text_body, html: item.html_body ?? undefined });
            await pool.query(`UPDATE email_outbox SET status='SENT',sent_at=now(),locked_until=NULL,last_error=NULL WHERE id=$1`, [item.id]);
        }
        catch (error) {
            const message = error instanceof Error ? error.message.slice(0, 1000) : 'Unknown SMTP error';
            await pool.query(`UPDATE email_outbox
                SET status='PENDING',next_attempt_at=now()+($2::text || ' milliseconds')::interval,
                    locked_until=NULL,last_error=$3
                WHERE id=$1`, [item.id, retryIntervalMs, message]);
            console.error(`Payment notification ${item.id} failed; retry scheduled in 10 minutes: ${message}`);
        }
    }
}

/** Notify active Good Morning super managers after a payment has committed. */
export async function notifyOwnerOfPayment(payment: PaymentNotification): Promise<void> {
    try {
        const recipients = await getPaymentNotificationRecipients();
        if (!recipients.length) {
            console.warn('Payment notification was not queued: configure recipients in Team & roles.');
            return;
        }

        const message = paymentEmail(payment);
        const dedupeKey = `${payment.business}:${payment.reference}`;
        const subject = `Payment received · ${payment.business} · MWK ${formatAmount(payment.amount)}`;
        for (const recipient of recipients) {
            await pool.query(`INSERT INTO email_outbox(dedupe_key,recipient,subject,text_body,html_body)
                VALUES($1,$2,$3,$4,$5) ON CONFLICT(dedupe_key,recipient) DO NOTHING`,
            [dedupeKey, recipient, subject, message.text, message.html]);
        }
        await processPaymentNotificationOutbox();
    }
    catch (error) {
        // Email delivery must not undo a payment already committed.
        console.error('Could not queue payment notification:', error);
    }
}

/** Saved recipients are authoritative. Until saved settings exist, retain the legacy fallbacks. */
export async function getPaymentNotificationRecipients(): Promise<string[]> {
    const saved = await pool.query<{ recipients: string[] }>(
        'SELECT recipients FROM payment_notification_settings WHERE id=true'
    );
    if (saved.rowCount) return saved.rows[0].recipients;

    const configuredRecipients = (process.env.PAYMENT_NOTIFICATION_EMAILS || '')
        .split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
    const envRecipients = [...new Set(configuredRecipients)];
    const valid = envRecipients.filter(email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (valid.length) return valid;

    const managers = await pool.query<{ email: string }>(
        "SELECT email FROM users WHERE active=true AND role='SUPER_MANAGER' ORDER BY created_at, id"
    );
    return [...new Set(managers.rows.map(manager => manager.email.trim().toLowerCase()).filter(email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))];
}

export async function sendPaymentNotificationTest(): Promise<{ email: string; sent: boolean; error?: string }[]> {
    const recipients = await getPaymentNotificationRecipients();
    const results: { email: string; sent: boolean; error?: string }[] = [];
    for (const email of recipients) {
        try {
            await sendEmail({
                to: email,
                subject: 'Good Morning · Test notification',
                text: 'This is a test email from Good Morning. If you received it, this address is configured to receive system notifications.',
            });
            results.push({ email, sent: true });
        }
        catch (error) {
            results.push({ email, sent: false, error: error instanceof Error ? error.message : 'Email could not be sent.' });
        }
    }
    return results;
}

/** Retry failed payment notification emails on startup and every ten minutes. */
export function startPaymentNotificationScheduler(): void {
    void processPaymentNotificationOutbox().catch(error => console.error('Payment notification retry failed:', error));
    setInterval(() => {
        void processPaymentNotificationOutbox().catch(error => console.error('Payment notification retry failed:', error));
    }, retryIntervalMs).unref();
}
