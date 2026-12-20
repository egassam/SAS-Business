-- Solo and Team prices (owner, 2026-12-20). Two ways to pay: month to month, or the year paid up front
-- ("yearly"). The first-year price with its 1-year commitment is gone: a plan that had it is month to
-- month from now on (its plan_intro_* dates stay, unused, as a record).
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_plan_term_check;
UPDATE businesses SET plan_term = 'monthly' WHERE plan_term = 'intro';
ALTER TABLE businesses ADD CONSTRAINT businesses_plan_term_check CHECK (plan_term IN ('monthly','yearly'));
