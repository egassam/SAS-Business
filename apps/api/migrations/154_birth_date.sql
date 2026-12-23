-- Adults on someone else's membership book their own classes from the client portal (owner, 2026-12-23). The whole date
-- of birth they gave there, encrypted: birthday_enc keeps only the month and day. Used only to check they're 18.
ALTER TABLE clients ADD COLUMN birth_date_enc text;
