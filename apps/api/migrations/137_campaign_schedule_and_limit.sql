-- Review ideas 15 and 5 (docs/REVIEW_IDEAS.md).
-- 15: a campaign can be scheduled for a day and time, and its report says why anyone was skipped.
ALTER TABLE campaigns DROP CONSTRAINT campaigns_state_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_state_check CHECK (state IN ('draft','scheduled','sending','sent','cancelled'));
ALTER TABLE campaigns
  ADD COLUMN scheduled_for timestamptz,
  -- Why a scheduled campaign is waiting or didn't go out: email turned off, or nobody left in the group.
  ADD COLUMN problem text CHECK (problem IN ('email_off','nobody')),
  ADD CONSTRAINT campaigns_scheduled_check CHECK (state <> 'scheduled' OR scheduled_for IS NOT NULL);
CREATE INDEX campaigns_scheduled_idx ON campaigns(scheduled_for) WHERE state = 'scheduled';
ALTER TABLE campaign_recipients ADD COLUMN skip_reason text CHECK (skip_reason IN ('said_no','limit','stopped'));
-- 5: at most this many marketing emails (campaigns and automatic ones) per client in 7 days; null for no limit.
ALTER TABLE businesses ADD COLUMN marketing_weekly_cap smallint DEFAULT 2 CHECK (marketing_weekly_cap BETWEEN 1 AND 7);
