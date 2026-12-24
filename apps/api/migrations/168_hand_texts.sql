-- Reminders a person texts from their own phone (owner, 2026-12-24: "build the tap-to-send list"). The app only opens
-- their texting app with the words filled in, so this is who tapped, for which client and day, never the words or number.
CREATE TABLE hand_texts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  visit_date text NOT NULL,
  -- The start times in the text, so a visit moved afterwards shows as needing a new one.
  minutes integer[] NOT NULL,
  sent_by uuid REFERENCES users(id) ON DELETE SET NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hand_texts_day ON hand_texts (business_id, visit_date, client_id);
