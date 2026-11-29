DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM payment_allocations GROUP BY payment_attempt_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Cannot roll back partial/advance rent payments while an attempt has multiple allocations';
  END IF;
END $$;

ALTER TABLE payment_attempts DROP COLUMN IF EXISTS verified_amount;
DROP INDEX IF EXISTS uq_rent_receipts_payment_allocation;
ALTER TABLE rent_receipts DROP COLUMN IF EXISTS payment_allocation_id;
CREATE UNIQUE INDEX IF NOT EXISTS uq_rent_receipts_payment_attempt
  ON rent_receipts(payment_attempt_id) WHERE payment_attempt_id IS NOT NULL;
DROP INDEX IF EXISTS uq_payment_allocations_attempt_charge;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_attempt ON payment_allocations(payment_attempt_id);
