-- Each provider sees only their own clients. A client becomes visible to another
-- provider only with the client's OK: a checkbox on their signed consent form
-- (share with every provider here), or recorded by their provider for chosen
-- providers. Owners, admins and managers follow the same rule. Bookkeepers never
-- see client details.

-- Who may see a client. kind 'provider': the client's own provider (added them,
-- they booked with them, imported them). kind 'shared': shared with the client's OK.
CREATE TABLE client_access (
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('provider','shared')),
  source       text NOT NULL CHECK (source IN ('created','booking','import','recorded','migration')),
  granted_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  revoked_by   uuid REFERENCES users(id),
  PRIMARY KEY (client_id, user_id)
);
CREATE INDEX client_access_user_idx ON client_access(business_id, user_id) WHERE revoked_at IS NULL;

-- Shared with every provider in the business (from the consent form, or recorded).
ALTER TABLE clients
  ADD COLUMN share_all boolean NOT NULL DEFAULT false,
  ADD COLUMN share_all_source text CHECK (share_all_source IN ('consent_form','recorded')),
  ADD COLUMN share_all_at timestamptz,
  ADD COLUMN share_all_by uuid REFERENCES users(id);

-- The consent form's sharing answer, recorded with the form (kept plain: a yes/no, no health detail).
ALTER TABLE intake_forms ADD COLUMN share_with_practice boolean;

-- Existing clients: the owner (who added them), and anyone who has seen them
-- (appointments or SOAP notes), keep seeing them. Nobody else.
INSERT INTO client_access (client_id, user_id, business_id, kind, source)
SELECT c.id, m.user_id, c.business_id, 'provider', 'migration'
  FROM clients c JOIN memberships m ON m.business_id = c.business_id AND m.role = 'owner'
ON CONFLICT DO NOTHING;
INSERT INTO client_access (client_id, user_id, business_id, kind, source)
SELECT DISTINCT a.client_id, a.staff_user_id, a.business_id, 'provider', 'migration'
  FROM appointments a JOIN memberships m ON m.business_id = a.business_id AND m.user_id = a.staff_user_id AND m.role <> 'bookkeeper'
ON CONFLICT DO NOTHING;
INSERT INTO client_access (client_id, user_id, business_id, kind, source)
SELECT DISTINCT n.client_id, n.author_user_id, n.business_id, 'provider', 'migration'
  FROM soap_notes n JOIN memberships m ON m.business_id = n.business_id AND m.user_id = n.author_user_id AND m.role <> 'bookkeeper'
ON CONFLICT DO NOTHING;
