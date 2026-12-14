-- Client portal invitations (owner, 2026-12-14: "send an email to individual clients with
-- the portal so I can have people try it out before I send to all").
--
-- Testing: the portal is on, but only invited clients can sign in, and its link stays out of
-- every other email and off the booking and business pages until the owner opens it to everyone.
ALTER TABLE businesses ADD COLUMN portal_testing boolean NOT NULL DEFAULT false;

-- One invitation email to a client. Single invites are sent at once; "Invite all clients"
-- queues one per email address and the background job sends them. The personal note typed
-- with a single invite is not stored.
CREATE TABLE portal_invites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id   uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  source      text NOT NULL CHECK (source IN ('one','all')),
  -- The portal address the email links to (the business's, no client details).
  link        text NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','skipped')),
  attempts    integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);
CREATE INDEX portal_invites_client_idx ON portal_invites(client_id, status);
CREATE INDEX portal_invites_pending_idx ON portal_invites(status) WHERE status IN ('pending','sending');

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','booking_refused','waitlist_offer','waitlist_joined','membership_welcome','membership_receipt','membership_failed','membership_renewal','membership_freeze','class_booked','class_spot','class_cancelled','portal_invite'));
