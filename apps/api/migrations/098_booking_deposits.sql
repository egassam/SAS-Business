-- Deposits for online booking (owner, 2026-12-14). Set per service: a dollar amount or a
-- percent of the price; none when left blank. Paid by card when the client books online, kept
-- as the client's account credit (owed to them) until the visit:
--   cancelled before the policy window: refunded to the card
--   late cancellation or no-show: kept (it pays toward the fee; any rest of the fee is still owed)
--   the visit happens: taken off the price at checkout
ALTER TABLE services
  ADD COLUMN deposit_kind text CHECK (deposit_kind IN ('amount', 'percent')),
  ADD COLUMN deposit_value integer,
  ADD CONSTRAINT services_deposit_check CHECK (
    (deposit_kind IS NULL) = (deposit_value IS NULL)
    AND (deposit_kind IS DISTINCT FROM 'percent' OR deposit_value BETWEEN 1 AND 100)
    AND (deposit_kind IS DISTINCT FROM 'amount' OR deposit_value BETWEEN 1 AND 1000000)
  );

-- Account credit can come in, and go back, by card online (a deposit and its refund).
ALTER TABLE client_credit_entries DROP CONSTRAINT client_credit_entries_method_check;
ALTER TABLE client_credit_entries ADD CONSTRAINT client_credit_entries_method_check
  CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','bank','zelle','card_online'));

--   paying   the card is being charged (the time is held; let go after 30 minutes unpaid)
--   paid     on the client's account until the visit
--   applied  used at checkout for the visit
--   refunded given back to the card (cancelled in time)
--   kept     kept for a late cancellation or no-show (sale_id: the "Kept deposit" sale)
--   failed   never paid (the time was let go)
CREATE TABLE booking_deposits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id          uuid NOT NULL REFERENCES clients(id),
  appointment_id     uuid NOT NULL REFERENCES appointments(id),
  visit_date         text NOT NULL CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  amount_cents       integer NOT NULL CHECK (amount_cents > 0),
  status             text NOT NULL DEFAULT 'paying' CHECK (status IN ('paying','paid','applied','refunded','kept','failed')),
  payment_intent_id  text,
  forms_ok           boolean NOT NULL DEFAULT true,
  credit_entry_id    uuid REFERENCES client_credit_entries(id),
  settled_cents      integer,
  sale_id            uuid REFERENCES sales(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  settled_at         timestamptz
);
CREATE INDEX booking_deposits_visit_idx ON booking_deposits(appointment_id, visit_date);
CREATE INDEX booking_deposits_paying_idx ON booking_deposits(created_at) WHERE status = 'paying';
CREATE INDEX booking_deposits_client_idx ON booking_deposits(client_id);
