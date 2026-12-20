-- Sales in progress (owner, 2026-12-20: "never lose a sale in progress"). Checkout and Quick sale save
-- what's been entered as it's filled in, so a refresh, a dropped signal or another phone can pick it up.
-- Anyone who can take sales sees them; untouched for 7 days, they are thrown away. The sale's details
-- (lines, payments, notes on gift certificates) are encrypted; the client id and total are for the list.
CREATE TABLE sale_drafts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  screen       text NOT NULL CHECK (screen IN ('checkout', 'quick_sale')),
  client_id    uuid REFERENCES clients(id) ON DELETE CASCADE,
  total_cents  integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  data_enc     text NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  updated_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sale_drafts_business_idx ON sale_drafts(business_id, updated_at DESC);
CREATE INDEX sale_drafts_client_idx ON sale_drafts(client_id);

-- The sale in progress a sale finished: the same one can't be finished twice (two phones), and a
-- late save from a slow connection can't bring a finished one back.
ALTER TABLE sales ADD COLUMN draft_id uuid;
CREATE UNIQUE INDEX sales_draft_idx ON sales(draft_id) WHERE draft_id IS NOT NULL;
