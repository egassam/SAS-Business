-- Fixing refunds recorded twice (owner, 2026-12-08). An owner can undo a refund that was only
-- written down (cash, check and the like, never one Stripe made). The row moves here, so every total
-- that reads sale_refunds stops counting it, and the record of what was undone is kept.
CREATE TABLE sale_refunds_undone (
  id            uuid PRIMARY KEY,
  sale_id       uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method        text NOT NULL,
  amount_cents  integer NOT NULL,
  reason_enc    text,
  refund_date   text NOT NULL,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL,
  undone_by     uuid NOT NULL REFERENCES users(id),
  undone_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sale_refunds_undone_sale_idx ON sale_refunds_undone(sale_id);

-- Money a void said was given back, then undone by an owner because it never left (kept for the record).
ALTER TABLE gift_certificates ADD COLUMN void_refund_undone_cents integer;
