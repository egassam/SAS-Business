-- Intake extras (owner, 2026-12-14): the owner's own questions at the end of the health history.
-- The questions are the business's wording (no client information). Answers are stored inside the
-- encrypted health history (intake_forms.content_enc) with the question wording copied in, and a
-- drawn signature inside the encrypted signature (intake_forms.signature_enc).
ALTER TABLE businesses ADD COLUMN intake_questions jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(intake_questions) = 'array' AND jsonb_array_length(intake_questions) <= 30);
