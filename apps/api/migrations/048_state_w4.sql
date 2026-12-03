-- The employee's state withholding form (NC-4, IL-W-4, A-4, IA W-4, G-4 and so on),
-- encrypted like the federal W-4. NULL: none on file, so the state's default applies.
ALTER TABLE payroll_people ADD COLUMN state_w4_enc text;
