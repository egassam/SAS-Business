-- Gift certificates bought while signed in to the client portal go on the buyer's own record (owner, 2026-12-23).
ALTER TABLE online_gift_orders ADD COLUMN client_id uuid REFERENCES clients(id) ON DELETE SET NULL;
CREATE INDEX online_gift_orders_client ON online_gift_orders (client_id) WHERE client_id IS NOT NULL;

-- The membership page opened from the client portal: its key works only as long as that portal session
-- (30 minutes idle, 8 hours at most, or Sign out). Only a hash of the key is kept.
CREATE TABLE member_portal_links (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portal_session_id  uuid NOT NULL REFERENCES portal_sessions(id) ON DELETE CASCADE,
  account_id         uuid NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
  token_hash         text NOT NULL UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX member_portal_links_session ON member_portal_links (portal_session_id);
CREATE INDEX member_portal_links_account ON member_portal_links (account_id);
