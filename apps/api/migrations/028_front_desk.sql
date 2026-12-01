-- Front desk: a person who schedules and checks out for every provider. After
-- signing the business's confidentiality agreement in the app, they see every
-- client's name and contact details, the full schedule, whether forms are signed,
-- and payments; never SOAP notes, form answers or health history.

ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner','admin','manager','staff','bookkeeper','front_desk'));
ALTER TABLE team_invitations DROP CONSTRAINT team_invitations_role_check;
ALTER TABLE team_invitations ADD CONSTRAINT team_invitations_role_check CHECK (role IN ('admin','manager','staff','bookkeeper','front_desk'));

-- When the person signed the confidentiality agreement (NULL: not yet; no client details until then).
ALTER TABLE memberships ADD COLUMN agreement_signed_at timestamptz;

-- The business's own wording (NULL: the built-in wording).
ALTER TABLE businesses ADD COLUMN staff_agreement_text text;

-- Each signature, with the exact wording agreed to. Never changed or removed.
CREATE TABLE staff_agreements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id),
  text         text NOT NULL,
  signed_name  text NOT NULL,
  signed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_agreements_member_idx ON staff_agreements(business_id, user_id);
CREATE TRIGGER staff_agreements_locked BEFORE UPDATE OR DELETE ON staff_agreements
  FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();
