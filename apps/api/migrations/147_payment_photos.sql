-- Pictures of a payment that came in (a check, cash, a Zelle screen), for the business's own
-- records (owner, 2026-12-22). On one invoice payment, or on a sale. A check shows the client's
-- name and bank account number, so the file is encrypted, and it is never shown to the client.
CREATE TABLE payment_photos (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  invoice_payment_id  uuid REFERENCES invoice_payments(id) ON DELETE CASCADE,
  sale_id             uuid REFERENCES sales(id) ON DELETE CASCADE,
  mime                text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp','image/heic')),
  size_bytes          integer NOT NULL CHECK (size_bytes > 0),
  file_enc            bytea NOT NULL,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  CHECK ((invoice_payment_id IS NULL) <> (sale_id IS NULL))
);
CREATE INDEX payment_photos_invoice_idx ON payment_photos(invoice_payment_id) WHERE deleted_at IS NULL;
CREATE INDEX payment_photos_sale_idx ON payment_photos(sale_id) WHERE deleted_at IS NULL;
CREATE INDEX payment_photos_business_idx ON payment_photos(business_id);
