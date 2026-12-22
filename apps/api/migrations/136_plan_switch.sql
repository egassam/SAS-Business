-- Switching a running plan between month to month and the year up front (loose end (p)): a yearly plan changes to
-- month to month when the year already paid ends, so the choice waits here until then.
ALTER TABLE businesses ADD COLUMN plan_next_term text CHECK (plan_next_term IN ('monthly'));
