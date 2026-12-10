-- Closing a business cancels its subscription at the end of the paid month (owner, 2026-12-10);
-- this marks a cancel the close made, so reopening the business undoes only that one.
ALTER TABLE businesses ADD COLUMN plan_canceled_by_close boolean NOT NULL DEFAULT false;
