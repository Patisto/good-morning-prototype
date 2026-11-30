# Deploy the API to your VPS with GitHub Actions and PM2

The workflow is `.github/workflows/deploy-backend.yml`. It builds on GitHub Actions, packages only compiled JavaScript, the schema, and production Node dependencies, copies that archive over SSH, creates the database if it is missing, runs migrations, bootstraps the initial account and rooms, then starts or reloads the API with PM2. It does not copy the frontend or source tree.

A new database receives the six existing hostel units and 49 room records, plus one `SUPER_MANAGER` login configured by you. Tenants, rent payments, restaurant items, grocery products, sales, expenses, and demo accounts are not seeded. Each deploy reruns the safe bootstrap: it leaves existing users and rooms as they are. If `good_morning` already exists, the workflow preserves its data and applies migrations; it will not erase existing sales or accounts.

## 1. Allow network traffic

In Lightsail's Networking firewall, allow TCP `22`, `80`, and `443`. Do not add `5432` or `4000`. On Ubuntu, inspect the existing firewall before changing rules:

```bash
sudo ufw status verbose
```

If UFW is inactive, add the OpenSSH, HTTP, and HTTPS allow rules before enabling it. If it is active or has custom rules, review them before making changes so SSH remains accessible.

The API binds to `127.0.0.1:4000`. Nginx should proxy your API hostname to that address; PostgreSQL stays local on `127.0.0.1:5432`.

## 2. Create PostgreSQL login roles once

SSH to the VPS and open PostgreSQL as its administrator:

```bash
sudo -u postgres psql
```

Create two separate login roles. The migration role can create the application database; the API role cannot create databases or alter the schema.

```sql
CREATE ROLE good_morning_migrator LOGIN CREATEDB;
\password good_morning_migrator
CREATE ROLE good_morning_app LOGIN;
\password good_morning_app
\quit
```

Use a strong password for each. When entering them into connection URLs below, URL-encode special characters. Use the same passwords in the matching environment files. PostgreSQL must accept loopback connections, which is the Ubuntu default; do not expose it publicly.

The GitHub deployment calls the compiled `dist/db/provision.js` to connect to the local PostgreSQL server as the migration role, create `good_morning` when absent, and set up runtime grants. The following migration step applies `schema.sql`.

## 3. Prepare a dedicated deploy account and directories

Use the Linux account that will receive the GitHub SSH key. For example, if it is `ubuntu`, SSH in as `ubuntu` and run:

```bash
sudo mkdir -p /srv/good-morning/releases /srv/good-morning/shared
sudo chown -R "$USER":"$USER" /srv/good-morning
chmod 750 /srv/good-morning /srv/good-morning/releases /srv/good-morning/shared
```

The deployment workflow extracts releases and runs PM2 as that SSH account, not as root. PM2 must be installed for that same account. Configure it to start after reboot once:

```bash
pm2 startup systemd
```

Run the `sudo ...` command PM2 prints, exactly as shown. The deploy workflow runs `pm2 save` after it starts the API.

## 4. Put application and bootstrap credentials on the VPS

Create `/srv/good-morning/shared/app.env`:

```dotenv
DATABASE_URL=
JWT_SECRET=
JWT_EXPIRES_IN=12h
PORT=4000
FRONTEND_URL=https://www.goodmorningmw.online,https://goodmorningmw.online
SALE_ERASE_KEY=SET_A_PRIVATE_RANDOM_KEY
# Brevo SMTP settings for payment notification emails:
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=YOUR_BREVO_SMTP_LOGIN
SMTP_PASSWORD=YOUR_BREVO_SMTP_KEY
SMTP_FROM=Good Morning <notifications@your-domain.example>
# PayChangu online hostel rent payments. Leave secrets empty until configured;
# the API remains available, while online-payment endpoints return 503.
PAYCHANGU_ENV=test
PAYCHANGU_BASE_URL=https://api.paychangu.com
PAYCHANGU_SECRET_KEY=
PAYCHANGU_WEBHOOK_SECRET=
PAYCHANGU_CALLBACK_URL=https://api.your-domain.example/api/webhooks/paychangu
PAYCHANGU_RETURN_URL=https://pay.goodmorningmw.online/
PAYMENT_CURRENCY=MWK
ALLOW_PARTIAL_PAYMENTS=true
MIN_PAYMENT_AMOUNT=0
ALLOW_OVERPAYMENT=false
LOOKUP_TOKEN_SECRET=
LOOKUP_TOKEN_TTL_SECONDS=600
PAYMENT_PENDING_EXPIRY_MINUTES=60
RECONCILE_INTERVAL_MINUTES=10
CORS_ALLOWED_ORIGINS=https://www.goodmorningmw.online,https://goodmorningmw.online,https://pay.goodmorningmw.online
```

Create `/srv/good-morning/shared/deploy.env`:

```dotenv
MIGRATION_DATABASE_URL=
SEED_SUPER_EMAIL=your-admin-email@example.com
SEED_SUPER_PASSWORD=CHOOSE_A_LONG_UNIQUE_PASSWORD
SEED_SUPER_NAME=Your Name
```

The initial login uses `SEED_SUPER_EMAIL` and `SEED_SUPER_PASSWORD`. Use a password with at least 12 characters. The seed skips account creation if any user already exists. Never put these database or login credentials in GitHub Actions secrets: the workflow reads them from these server-side files, and the API process only receives `app.env` values.

Create and protect the files as the same Linux account that runs PM2:

```bash
nano /srv/good-morning/shared/app.env
nano /srv/good-morning/shared/deploy.env
chmod 600 /srv/good-morning/shared/app.env /srv/good-morning/shared/deploy.env
```

Generate a JWT secret on the VPS with `openssl rand -hex 32`. `FRONTEND_URL` accepts a comma-separated list of exact browser origins; include both the `www` and apex domains if users may open either. Keep each origin exact, including `https://` and any non-default port. The app and deployment connection URLs should use the role passwords from step 2.

Set `SALE_ERASE_KEY` to a private random value. Managers must enter that exact value to erase a sale; there is no default key. Generate one on the VPS with `openssl rand -hex 24`, save it in `app.env`, and redeploy so the API receives it.

Payment notifications are sent to active users with the `SUPER_MANAGER` role. In Brevo, copy the SMTP login and generate an SMTP key from **Settings → SMTP & API**; the SMTP key is not your Brevo account password or API key. Use a verified sender address on a domain authenticated with Brevo. Brevo recommends port 587; the service uses STARTTLS on that port. If SMTP is unavailable or the manager account has no valid email, the payment remains recorded and the notification failure is logged by the API.

PayChangu settings are optional for API startup. To enable online hostel rent payments, set the secret key, webhook secret, public HTTPS callback URL, public payment-page return URL, and a strong random `LOOKUP_TOKEN_SECRET`. Configure the same callback URL in the PayChangu dashboard. Update `payment-portal/code.html` so `API_BASE_URL` points to this API's public `/api` origin. Until these values are configured, manual operations continue and the online payment lookup reports that online payments are unavailable.

## 5. Configure GitHub Actions access

Add an SSH public key for the VPS login account to that account's `~/.ssh/authorized_keys`. Keep its matching private key on your computer and register it in the repository at **Settings → Secrets and variables → Actions**.

Add these Actions variables:

- `VPS_HOST`: the VPS static IPv4 address or DNS name.
- `VPS_USER`: the Linux account prepared in step 3, for example `ubuntu`.
- `VPS_SSH_PORT`: SSH port; optional when it is `22`. Do not set this to the API port (`3000` is commonly used by the app, not SSH).
- `VPS_KNOWN_HOSTS`: the verified SSH host key line for this host.

Add the private deployment key as an Actions variable or secret:

- `VPS_SSH_KEY`: the unencrypted OpenSSH private deployment key paired with the public key installed on the VPS. The workflow accepts the raw multiline key or a one-line base64-encoded key. It checks the variables `VPS_SSH_KEY_ACTION2`, `VPS_SSH_KEY_B64`, and `VPS_SSH_KEY`, then secrets named `VPS_SSH_KEY_B64` or `VPS_SSH_KEY`.

Get the host key line from a trusted connection, or inspect `ssh-keyscan -H -p 22 YOUR_VPS_HOST` and compare its fingerprint with the server before saving it. Never disable host-key checking in the workflow.

## 6. Set up Nginx for the API hostname

Point a DNS A record such as `api.example.com` to the VPS static IP. Add an Nginx site that proxies the API hostname to `http://127.0.0.1:4000`, forwarding the original `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto` headers. Then obtain and renew a TLS certificate for that hostname. The Lightsail and Ubuntu firewalls should allow 80/443 for certificate validation and HTTPS requests. Set `FRONTEND_URL` in `app.env` to the frontend's actual origin.

## 7. Host the payment portal on the same VPS

The static payment portal is deployed by `.github/workflows/deploy-payment-portal.yml`. It copies `payment-portal/code.html` to `/var/www/pay.goodmorningmw.online/index.html`. It does not run a payment service on the VPS; browser requests go to the API URL configured in GitHub Actions.

### One-time DNS and Nginx setup

1. In the DNS provider for `goodmorningmw.online`, add an **A** record named `pay` pointing to the VPS public static IP. Wait for it to resolve before requesting the certificate.
2. From the repository root on your computer, copy the included Nginx site config to the VPS (replace the host/user with the same values used by the Actions workflow):

   ```bash
   scp payment-portal/nginx-pay.goodmorningmw.online.conf ubuntu@YOUR_VPS_HOST:/tmp/pay.goodmorningmw.online.conf
   ssh ubuntu@YOUR_VPS_HOST 'sudo install -m 644 /tmp/pay.goodmorningmw.online.conf /etc/nginx/sites-available/pay.goodmorningmw.online.conf && sudo ln -s /etc/nginx/sites-available/pay.goodmorningmw.online.conf /etc/nginx/sites-enabled/pay.goodmorningmw.online.conf && sudo nginx -t && sudo systemctl reload nginx && rm /tmp/pay.goodmorningmw.online.conf'
   ```
   Replace `ubuntu` with the VPS SSH account. The site root is `/var/www/pay.goodmorningmw.online`.
3. Issue the HTTPS certificate:

   ```bash
   sudo certbot --nginx -d pay.goodmorningmw.online
   ```

   Choose the option to redirect HTTP to HTTPS. Confirm `https://pay.goodmorningmw.online` loads after DNS and certificate issuance.

### GitHub Actions settings and API

The workflow uses the same VPS Actions variables as the backend deployment: `VPS_HOST`, `VPS_USER`, `VPS_PORT` (optional, defaults to 22), `VPS_SSH_KEY_B64`, and `VPS_KNOWN_HOSTS`. The SSH account needs passwordless `sudo` for `install`, `tar`, and `chown`, as it does for backend deployment.

Add the Actions variable `PAYMENT_API_BASE_URL` with the public API base URL, including `/api` (for example `https://api.goodmorningmw.online/api`). Use the actual HTTPS API hostname configured in your Nginx/API deployment. Also add `https://pay.goodmorningmw.online` to `CORS_ALLOWED_ORIGINS` in `/srv/good-morning/shared/app.env`, while keeping any existing allowed origins, then restart/redeploy the API so the new origin is active. Set `PAYCHANGU_CALLBACK_URL=https://api.goodmorningmw.online/api/webhooks/paychangu` and `PAYCHANGU_RETURN_URL=https://pay.goodmorningmw.online/` in the same file, then redeploy the API. The callback URL must use the API hostname: PayChangu returns successful checkout customers to this callback, and the API verifies the transaction before redirecting them to the payment portal. Configure the same API callback URL in the PayChangu dashboard's webhook settings.

Once DNS, Nginx, TLS, and those Actions/environment settings are ready, push changes under `payment-portal/` to `main` or run **Actions → Deploy payment portal → Run workflow**. The first workflow run can publish the files before Nginx is configured; the site becomes reachable after the Nginx and certificate steps above.

## 8. Deploy the API

Push the workflow and setup changes to the GitHub repository's `main` branch, or start **Actions → Build and deploy backend → Run workflow**. The release is built on GitHub and copied to `/srv/good-morning/releases/<commit>`. The workflow does not SSH-clone the repository or build on the VPS. Check `/api/health` through the HTTPS API hostname and use `pm2 status` / `pm2 logs good-morning-api` on the server.

The workflow requires Node 22 on the runner and uses the production dependency versions in `package-lock.json`. Change the workflow branch filter if your deployment branch is not `main`.
