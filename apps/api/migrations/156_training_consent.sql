-- Personal training clients sign a consent too, in wording written for training (owner, 2026-12-24). It's its own form, so
-- someone who comes for both signs both, and a signed massage consent isn't taken for a training one.
ALTER TABLE intake_requests DROP CONSTRAINT intake_requests_kinds_check;
ALTER TABLE intake_requests ADD CONSTRAINT intake_requests_kinds_check CHECK (kinds <@ ARRAY['health_history','training','consent','training_consent','insurance'] AND cardinality(kinds) > 0);
ALTER TABLE intake_forms DROP CONSTRAINT intake_forms_kind_check;
ALTER TABLE intake_forms ADD CONSTRAINT intake_forms_kind_check CHECK (kind IN ('health_history','training','consent','training_consent','insurance'));
-- The business's own wording (NULL: the built-in wording). Not client information.
ALTER TABLE businesses ADD COLUMN intake_training_consent_text text;
