-- Organizations (a team or company, like a university's athletics department, owner 2026-12-17) can be booked
-- several times at the same time by staff, each visit with a different staff member. Off for everyone else.
ALTER TABLE clients ADD COLUMN multi_booking boolean NOT NULL DEFAULT false;
