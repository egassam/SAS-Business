-- Gift certificate expiration (owner, 2026-12-09: "They can expire after 5 years from purchase in Kansas").
-- Each business chooses: never (the default, and the rule in states that forbid expiration) or a number of
-- years after purchase, never fewer than 5 (federal CARD Act; Kansas K.S.A. 50-6,108).
ALTER TABLE businesses
  ADD COLUMN gift_expire_years smallint CHECK (gift_expire_years IS NULL OR gift_expire_years BETWEEN 5 AND 25);

-- The last day a certificate can be used (YYYY-MM-DD, the business's own date), fixed when it is sold and
-- printed on it. Certificates already sold keep NULL: they were sold as "does not expire" and stay that way.
ALTER TABLE gift_certificates
  ADD COLUMN expires_on text CHECK (expires_on IS NULL OR expires_on ~ '^\d{4}-\d{2}-\d{2}$');
