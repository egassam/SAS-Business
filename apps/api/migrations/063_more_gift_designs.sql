-- More gift certificate designs: seasons, holidays, spa and wellness, elegant.
ALTER TABLE gift_certificates DROP CONSTRAINT IF EXISTS gift_certificates_design_check;
ALTER TABLE gift_certificates ADD CONSTRAINT gift_certificates_design_check
  CHECK (design IN ('classic','calm','floral','celebrate','holiday','winter','festive','hearts','relax','brand',
                    'easter','mothers','fathers','thanksgiving','spring','summer','autumn',
                    'lavender','bamboo','eucalyptus','lotus','gold','marble','modern'));
