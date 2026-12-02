-- The secret key that lets an owner read the No SAS Business website's early list
-- (only on an install with EARLY_LIST_URL set). Encrypted; never shown again after it is made.
ALTER TABLE businesses ADD COLUMN early_list_key_enc text;
