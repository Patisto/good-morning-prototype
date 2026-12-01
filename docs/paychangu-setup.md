# PayChangu setup

Create a PayChangu merchant account with Mobile Money Direct Charge enabled
for Malawi, obtain the secret key and webhook secret, and configure a public
HTTPS webhook URL:

```dotenv
PAYCHANGU_ENV=test
PAYCHANGU_BASE_URL=https://api.paychangu.com
PAYCHANGU_SECRET_KEY=server-only-key
PAYCHANGU_WEBHOOK_SECRET=dashboard-webhook-secret
PAYCHANGU_CALLBACK_URL=https://api.example.com/api/webhooks/paychangu
PAYCHANGU_RETURN_URL=https://payments.example.com/
PAYMENT_CURRENCY=MWK
```

Use test credentials and test mode before production. Configure the dashboard
webhook as `https://api.example.com/api/webhooks/paychangu`. Never put either
secret in frontend environment variables or source control. The integration
can be disabled by leaving the PayChangu secrets unset; cash and manually
recorded merchant payments continue to work.

`PAYCHANGU_CALLBACK_URL` is sent during checkout initialization. Register the
same public HTTPS endpoint in PayChangu's API & Webhooks dashboard:
`https://api.example.com/api/webhooks/paychangu` (`POST`). `PAYCHANGU_RETURN_URL`
must be the public rental payment portal URL. PayChangu returns users there
with the internal transaction reference in the `ref` query parameter; the
portal verifies it through `GET /api/public/rental-payments/status/:reference`.
Configure the webhook secret from the PayChangu dashboard as
`PAYCHANGU_WEBHOOK_SECRET`; the endpoint validates the exact raw request body
using HMAC-SHA-256 and independently queries PayChangu before posting payment.

Direct Charge requires the merchant account to support the selected operator.
The backend uses the documented Airtel Money and TNM Mpamba operator reference
IDs and the charge initialization and verification endpoints.
