-- Gift certificates: a dollar balance someone paid for in advance. Money
-- received is owed to the holder (a liability) until it is used.
CREATE TABLE gift_certificates (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code_lookup          text NOT NULL UNIQUE,
  code_enc             text NOT NULL,
  initial_cents        integer NOT NULL CHECK (initial_cents > 0),
  sale_id              uuid REFERENCES sales(id),
  recipient_name_enc   text NOT NULL,
  recipient_email_enc  text,
  from_name_enc        text NOT NULL,
  message_enc          text,
  design               text NOT NULL CHECK (design IN ('classic','calm','floral','celebrate')),
  deliver_method       text NOT NULL CHECK (deliver_method IN ('print','email')),
  deliver_at           timestamptz,
  delivered_at         timestamptz,
  created_by           uuid NOT NULL REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_date         text NOT NULL CHECK (created_date ~ '^\d{4}-\d{2}-\d{2}$'),
  voided_at            timestamptz,
  voided_date          text,
  void_refund_cents    integer NOT NULL DEFAULT 0,
  void_method          text CHECK (void_method IN ('cash','check','venmo','cashapp','card_external','other'))
);
CREATE INDEX gift_certificates_business_idx ON gift_certificates(business_id);
CREATE INDEX gift_certificates_delivery_idx ON gift_certificates(deliver_at) WHERE deliver_method = 'email' AND delivered_at IS NULL;

-- Uses (positive) and returns (negative) of a certificate's balance.
CREATE TABLE gift_redemptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id        uuid NOT NULL REFERENCES gift_certificates(id),
  sale_id        uuid REFERENCES sales(id),
  amount_cents   integer NOT NULL CHECK (amount_cents <> 0),
  redeemed_date  text NOT NULL CHECK (redeemed_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gift_redemptions_gift_idx ON gift_redemptions(gift_id);

ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_kind_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_kind_check CHECK (kind IN ('service','product','custom','package','gift'));

ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift'));
ALTER TABLE sale_payments ADD COLUMN gift_certificate_id uuid REFERENCES gift_certificates(id);

ALTER TABLE sale_refunds DROP CONSTRAINT sale_refunds_method_check;
ALTER TABLE sale_refunds ADD CONSTRAINT sale_refunds_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift'));

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift'));
ALTER TABLE email_log ADD COLUMN gift_id uuid REFERENCES gift_certificates(id);
