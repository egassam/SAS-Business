-- Whether HIPAA applies to the business (owner, 2026-12-11: the app is for any type of business). The owner answers
-- it; it starts from the business type (health and wellness types: yes). Where it is no, waitlist entries are seen
-- by everyone who takes bookings. Encryption, the activity log and keeping health details out of emails stay on
-- for every business either way.
ALTER TABLE businesses ADD COLUMN hipaa boolean;
UPDATE businesses SET hipaa = healthcare;
ALTER TABLE businesses ALTER COLUMN hipaa SET NOT NULL;
ALTER TABLE businesses ALTER COLUMN hipaa SET DEFAULT true;
