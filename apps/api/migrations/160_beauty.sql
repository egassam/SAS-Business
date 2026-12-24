-- Lash, brow, waxing and tanning (owner, 2026-12-24): a beauty form with a signed consent once a year, and patch tests.
-- The form's answers (allergies, skin conditions, medicines) are health information: encrypted with the other forms.
ALTER TABLE intake_requests DROP CONSTRAINT intake_requests_kinds_check;
ALTER TABLE intake_requests ADD CONSTRAINT intake_requests_kinds_check CHECK (kinds <@ ARRAY['health_history','training','beauty','consent','training_consent','insurance'] AND cardinality(kinds) > 0);
ALTER TABLE intake_forms DROP CONSTRAINT intake_forms_kind_check;
ALTER TABLE intake_forms ADD CONSTRAINT intake_forms_kind_check CHECK (kind IN ('health_history','training','beauty','consent','training_consent','insurance'));
-- The business's own consent wording (NULL: the built-in wording), and how long a patch test counts.
ALTER TABLE businesses ADD COLUMN intake_beauty_consent_text text;
ALTER TABLE businesses ADD COLUMN patch_test_months integer NOT NULL DEFAULT 6 CHECK (patch_test_months BETWEEN 1 AND 24);
-- Its visits ask for the beauty form; and whether it needs a patch test first (waxing usually doesn't).
ALTER TABLE services ADD COLUMN beauty boolean NOT NULL DEFAULT false;
ALTER TABLE services ADD COLUMN patch_test boolean NOT NULL DEFAULT false;
-- The client's last patch test (encrypted JSON: date, whether they reacted, and who said so).
ALTER TABLE clients ADD COLUMN patch_test_enc text;
-- A new part: off for businesses that don't have it yet (turned on in More, Modules).
UPDATE businesses SET menu_off = array_append(menu_off, 'beauty') WHERE NOT 'beauty' = ANY(menu_off);
