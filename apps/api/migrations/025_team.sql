-- The team: practitioners of different specialties joining a business by invitation.

-- What each person does (massage, chiropractic, ...), and which specialty a service
-- belongs to (NULL: anyone can do it). Online booking offers a service only with
-- people of its specialty.
ALTER TABLE memberships ADD COLUMN specialty text;
ALTER TABLE services ADD COLUMN specialty text;

-- Massage practices: the owner is a massage therapist, and the built-in massage
-- services belong to massage.
UPDATE memberships m SET specialty = 'massage' FROM businesses b
 WHERE b.id = m.business_id AND b.template_id = 'massage' AND m.role = 'owner' AND m.specialty IS NULL;
UPDATE services s SET specialty = 'massage' FROM businesses b
 WHERE b.id = s.business_id AND b.template_id = 'massage' AND s.specialty IS NULL
   AND s.name IN ('30-minute massage', '60-minute massage', '90-minute massage');

-- Invitations. The link's random token is never stored, only its SHA-256. The
-- invitation is for one email address: only an account with that email can accept.
CREATE TABLE team_invitations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  email_lookup  text NOT NULL,
  email_enc     text NOT NULL,
  name_enc      text,
  role          text NOT NULL CHECK (role IN ('admin','manager','staff','bookkeeper')),
  specialty     text,
  expires_at    timestamptz NOT NULL,
  accepted_at   timestamptz,
  accepted_by   uuid REFERENCES users(id),
  cancelled_at  timestamptz,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_invitations_business_idx ON team_invitations(business_id);

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite'));
