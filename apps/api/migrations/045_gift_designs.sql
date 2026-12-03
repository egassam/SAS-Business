-- Gift certificate designs: more designs (holiday, winter, new year, hearts, relax,
-- the business's own colors), the words at the top, and an optional "good for" line.
-- Both are typed by staff about a person, so they are encrypted like the message.
ALTER TABLE gift_certificates DROP CONSTRAINT IF EXISTS gift_certificates_design_check;
ALTER TABLE gift_certificates ADD CONSTRAINT gift_certificates_design_check
  CHECK (design IN ('classic','calm','floral','celebrate','holiday','winter','festive','hearts','relax','brand'));
ALTER TABLE gift_certificates ADD COLUMN headline_enc text;
ALTER TABLE gift_certificates ADD COLUMN good_for_enc text;
