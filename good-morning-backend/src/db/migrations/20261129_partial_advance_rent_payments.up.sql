-- Expand each verified PayChangu attempt to allocate to multiple rent charges.
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS verified_amount numeric(12,2);
DROP INDEX IF EXISTS uq_payment_allocations_attempt;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_attempt_charge
  ON payment_allocations(payment_attempt_id,rental_invoice_id);

ALTER TABLE rent_receipts ADD COLUMN IF NOT EXISTS payment_allocation_id uuid REFERENCES payment_allocations(id);
UPDATE rent_receipts r SET payment_allocation_id=a.id
FROM payment_allocations a
WHERE r.payment_attempt_id=a.payment_attempt_id
  AND r.charge_id=a.rental_invoice_id
  AND r.payment_allocation_id IS NULL;

DROP INDEX IF EXISTS uq_rent_receipts_payment_attempt;
CREATE UNIQUE INDEX IF NOT EXISTS uq_rent_receipts_payment_allocation
  ON rent_receipts(payment_allocation_id) WHERE payment_allocation_id IS NOT NULL;
