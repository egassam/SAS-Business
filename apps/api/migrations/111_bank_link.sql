-- Live bank connection (Replace QuickBooks part 8, owner 2026-12-17): Plaid or Stripe Financial Connections,
-- chosen by No SAS Business; only for businesses where HIPAA is off. Tokens, names and the bank's own ids are
-- encrypted; the bank's ids also have a lookup hash so a provider's notice can find its connection.
ALTER TABLE platform_settings
  ADD COLUMN bank_provider text CHECK (bank_provider IN ('plaid','stripe')),
  ADD COLUMN plaid_env text NOT NULL DEFAULT 'sandbox' CHECK (plaid_env IN ('sandbox','production')),
  ADD COLUMN plaid_client_id text,
  ADD COLUMN plaid_secret_enc text;

CREATE TABLE bank_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('plaid','stripe')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','needs_login','error')),
  institution_enc text,
  -- Plaid: the item id (lookup hash for its notices) and access token. Stripe: the session id.
  item_lookup text,
  item_enc text,
  access_enc text,
  cursor_enc text,
  start_date date NOT NULL,
  last_sync_at timestamptz,
  last_error text,
  sync_requested_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz
);
CREATE INDEX bank_connections_business_idx ON bank_connections (business_id) WHERE disconnected_at IS NULL;
CREATE INDEX bank_connections_item_idx ON bank_connections (item_lookup);

CREATE TABLE bank_connection_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_lookup text NOT NULL,
  account_enc text NOT NULL,
  name_enc text NOT NULL,
  mask_enc text,
  kind text NOT NULL CHECK (kind IN ('depository','credit','other')),
  -- The books account its lines go to; null: not brought in.
  ledger_account_id uuid REFERENCES ledger_accounts(id),
  -- Stripe: the newest transaction refresh read, and when one was last asked for.
  last_refresh_id text,
  refresh_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, account_lookup)
);
-- One connected account per books account.
CREATE UNIQUE INDEX bank_connection_accounts_ledger_idx ON bank_connection_accounts (ledger_account_id) WHERE ledger_account_id IS NOT NULL;

ALTER TABLE bank_imports ADD COLUMN connection_id uuid REFERENCES bank_connections(id) ON DELETE SET NULL;
-- An uploaded line a connected line turned out to repeat: the provider's line id (not about anyone).
ALTER TABLE bank_lines ADD COLUMN provider_ref text;
CREATE INDEX bank_lines_provider_ref_idx ON bank_lines (account_id, provider_ref) WHERE provider_ref IS NOT NULL;
