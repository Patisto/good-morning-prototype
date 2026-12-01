# PayChangu payment lifecycle tests

`npm test` runs fast unit tests. The payment lifecycle integration suite uses the
real PostgreSQL schema, database constraints, Express routes, and payment
services; only PayChangu's verify API is controlled by test fixtures. It fails
unless `PAYMENT_TEST_DATABASE_URL` points to a loopback PostgreSQL database
named `payment_lifecycle_test`.

Run it against a disposable PostgreSQL 16 container with no persistent volume:

```sh
docker run --rm -d --name gm-payment-lifecycle-test-pg \
  -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=payment_lifecycle_test \
  -p 127.0.0.1:55439:5432 postgres:16-alpine
PAYMENT_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55439/payment_lifecycle_test \
  npm run test:payment-integration
docker stop gm-payment-lifecycle-test-pg
```

The integration suite covers webhook-before-return, return-before-webhook,
duplicate webhooks, reference/amount/currency mismatch, unknown references,
invalid signatures, provider outage and recovery, provider pending-to-success,
concurrent webhook and return requests, independent verifier instances racing
through PostgreSQL row locks, and repeat processing of an already successful
payment. It checks the attempt, allocation, and receipt rows directly.

These tests do not contact PayChangu or exercise PayChangu dashboard delivery,
real credentials, network retry timing, or the browser UI. Run those checks in
PayChangu test mode in a deployed staging environment.
