-- The state the business is in, and how it counts income (owner, 2026-12-09: "It should just be a
-- standard built in for the state. Every gift certificate has to expire at some point depending on the
-- state and be counted as revenue"; "yes build all three").

-- Two-letter state (or DC). Gift certificate expiration follows its rule (packages/core/src/gift-laws.ts).
ALTER TABLE businesses ADD COLUMN state text CHECK (state IS NULL OR state ~ '^[A-Z]{2}$');

-- From payroll, where the business pays people in exactly one state.
UPDATE businesses b SET state = p.state
  FROM (SELECT business_id, MIN(state) AS state FROM payroll_state_accounts GROUP BY business_id HAVING COUNT(*) = 1) p
 WHERE p.business_id = b.id;

-- The first business on the server is the owner's own practice in Manhattan, Kansas (owner, 2026-12-07).
UPDATE businesses SET state = 'KS'
 WHERE state IS NULL AND id = (SELECT id FROM businesses ORDER BY created_at, id LIMIT 1) AND plan_status = 'comped';

-- The state's rule replaces the per-business choice made in 071. Certificates keep the dates printed on them.
ALTER TABLE businesses DROP COLUMN gift_expire_years;

-- How reports count income: accrual (prepaid money is income when used, as the reports have always done)
-- or cash (income the day the money comes in).
ALTER TABLE businesses ADD COLUMN accounting_basis text NOT NULL DEFAULT 'accrual' CHECK (accounting_basis IN ('cash','accrual'));
