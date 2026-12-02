-- A private note on each invoice line (for example, which therapist did it, to pay them).
-- Only the business sees it: it is never printed or emailed. Encrypted, as it can name people.
ALTER TABLE invoice_lines ADD COLUMN private_note_enc text;
