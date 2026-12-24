-- A texting number belongs to one business (the carriers' rule; AWS sent the shared number's registration back,
-- found 2026-12-24). Its id in AWS End User Messaging (phone-...); without one a business can't text.
ALTER TABLE businesses ADD COLUMN text_number_id text;
CREATE UNIQUE INDEX businesses_text_number ON businesses (text_number_id) WHERE text_number_id IS NOT NULL;
-- +1 833-750-6791 is BCS Wellness's (owner, 2026-12-24).
UPDATE businesses SET text_number_id = 'phone-5146cac2e0554d8cb0d2f3b5dcd810f5' WHERE booking_slug = 'bcs-wellness';
