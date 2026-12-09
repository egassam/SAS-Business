-- The owner chooses gift certificate expiration (owner, 2026-12-09: "We should just let the business owner
-- have a selection box for the expiration date. Let them have the liability instead of us").
-- NULL: follow the state's rule (the suggestion); 0: never expire; 5 to 25: years after purchase.
-- Never fewer than 5 years: federal law (12 CFR 1005.20) applies in every state.
ALTER TABLE businesses ADD COLUMN gift_expire_years smallint CHECK (gift_expire_years IS NULL OR gift_expire_years = 0 OR gift_expire_years BETWEEN 5 AND 25);
