-- One credit card surcharge for the whole business (owner, 2026-12-11): QR checkout, invoice pay links
-- and online gift certificates. card_fee_bps (062) is its rate; it is charged from this date on
-- (NULL: already on). Visa and Mastercard need 30 days' notice, so the date is usually a month out.
ALTER TABLE businesses ADD COLUMN surcharge_starts_on date;

-- The surcharge the client paid on top of the amount asked for (credit cards only).
ALTER TABLE card_requests ADD COLUMN fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0);
ALTER TABLE invoice_card_attempts ADD COLUMN fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0);
-- On an invoice payment, amount_cents is what went to the invoice; fee_cents was charged on top (income of its own).
ALTER TABLE invoice_payments ADD COLUMN fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0);
-- The rate it was charged at, for the receipt line "Credit card surcharge (3%)".
ALTER TABLE card_requests ADD COLUMN fee_bps integer NOT NULL DEFAULT 0 CHECK (fee_bps BETWEEN 0 AND 300);
ALTER TABLE invoice_card_attempts ADD COLUMN fee_bps integer NOT NULL DEFAULT 0 CHECK (fee_bps BETWEEN 0 AND 300);
ALTER TABLE invoice_payments ADD COLUMN fee_bps integer NOT NULL DEFAULT 0 CHECK (fee_bps BETWEEN 0 AND 300);
ALTER TABLE online_gift_orders ADD COLUMN fee_bps integer NOT NULL DEFAULT 0 CHECK (fee_bps BETWEEN 0 AND 300);

-- A sale line of its own: kept out of discounts and tax, counted as surcharge income.
ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_kind_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_kind_check CHECK (kind IN ('service','product','custom','package','gift','fee','surcharge'));
