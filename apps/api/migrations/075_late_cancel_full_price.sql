-- A late cancellation can cost the full price of the appointment (the client's own price
-- for the service, else the service's price) instead of a set fee (owner, 2026-12-09).
-- Staff still choose, when cancelling, whether to charge it (not when the time was filled).
ALTER TABLE businesses ADD COLUMN late_cancel_full_price boolean NOT NULL DEFAULT false;
