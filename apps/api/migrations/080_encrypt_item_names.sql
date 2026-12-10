-- Following HIPAA as a practice (owner, 2026-12-10): item names on sales and package names can name a
-- treatment, so they are stored encrypted (name_enc). When the app starts it encrypts the names already
-- stored and then removes the plain column (src/encrypt-names.ts), since the key isn't available here.
ALTER TABLE sale_lines ADD COLUMN name_enc text;
ALTER TABLE sale_lines ALTER COLUMN name DROP NOT NULL;
ALTER TABLE client_packages ADD COLUMN name_enc text;
ALTER TABLE client_packages ALTER COLUMN name DROP NOT NULL;
