-- SOAP notes on a phone (owner, 2026-12-20). Quick phrases: each provider's own saved sentences, tapped into
-- any part of a note. They can hold health words, so the whole list is encrypted. The evening email
-- ("You have 2 notes to finish", a count only) goes once a day per person per business.
CREATE TABLE note_phrases (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  phrases_enc  text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id)
);

ALTER TABLE memberships ADD COLUMN notes_reminded_on text CHECK (notes_reminded_on ~ '^\d{4}-\d{2}-\d{2}$');
