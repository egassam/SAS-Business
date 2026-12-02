-- The business page: a public page about the business, at /p/<page_slug>.
-- Business information only (about, services, hours, contact, links); never customers.
ALTER TABLE businesses
  ADD COLUMN page_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN page_slug    text UNIQUE CHECK (page_slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  ADD COLUMN page         jsonb NOT NULL DEFAULT '{}'::jsonb;
