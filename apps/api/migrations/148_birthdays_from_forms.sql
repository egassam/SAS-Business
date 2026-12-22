-- Birthdays from the intake form (owner, 2026-12-22): new forms fill in the client's birthday when
-- they're sent. Forms already on file are read once for each business there is now, to fill in empty
-- birthdays (apps/api/src/form-birthdays.ts). A new business has nothing to catch up on.
ALTER TABLE businesses ADD COLUMN form_birthdays_at timestamptz;
ALTER TABLE businesses ALTER COLUMN form_birthdays_at SET DEFAULT now();
