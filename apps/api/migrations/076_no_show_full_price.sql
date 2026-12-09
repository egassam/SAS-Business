-- A no-show can cost the full price of the appointment (the client's own price for the
-- service, else the service's price) instead of a set fee (owner, 2026-12-09).
ALTER TABLE businesses ADD COLUMN no_show_full_price boolean NOT NULL DEFAULT false;
