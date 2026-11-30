-- The forms link in booking confirmations and reminders, when a client still
-- needs forms. Those links are made by the app, not a person, so created_by can
-- be empty and source says where the link went.
ALTER TABLE intake_requests ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE intake_requests ADD COLUMN source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','booking','reminder'));
ALTER TABLE intake_requests ADD CONSTRAINT intake_requests_creator_check CHECK (source <> 'staff' OR created_by IS NOT NULL);

ALTER TABLE businesses
  -- Put the forms link in booking confirmations and reminders when forms are needed.
  ADD COLUMN intake_link_in_emails boolean NOT NULL DEFAULT true,
  -- The web address clients can open (for links in emails). Learned from where signed-in
  -- staff use the app (never from public pages), unless the hosted version sets PUBLIC_URL.
  ADD COLUMN public_base_url text;
