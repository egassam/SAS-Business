-- Practice business (owner, 2026-12-17): a separate business filled with fake data where testers can try
-- accounting and payroll without touching the owner's own business. Never billed, never the platform admin's
-- business, and nothing in it reaches the outside world (no email, texts, card charges or outside connections).
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_plan_status_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_plan_status_check CHECK (plan_status IN ('none','active','past_due','canceled','comped','practice'));
-- Practice businesses can invite more owners (each tester gets everything).
ALTER TABLE team_invitations DROP CONSTRAINT IF EXISTS team_invitations_role_check;
ALTER TABLE team_invitations ADD CONSTRAINT team_invitations_role_check CHECK (role IN ('owner','admin','manager','staff','bookkeeper','accountant','front_desk'));
