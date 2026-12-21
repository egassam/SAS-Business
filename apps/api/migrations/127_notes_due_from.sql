-- Notes to finish start on a business's own date (owner, 2026-12-21, after an evening email said "59 notes to
-- finish": "Didn't go back in time on this. Start is as of January first"). Visits before it never count on the
-- Notes to finish list, the home screen card or the evening email. Businesses already here start January 1, 2027
-- (BCS Wellness's fresh start); a new business starts about the day it's made (the day before, by the server's
-- clock, so an evening sign-up in the Americas still counts its own day), so visits imported from another app
-- don't count either.
ALTER TABLE businesses ADD COLUMN notes_due_from date NOT NULL DEFAULT (CURRENT_DATE - 1);
UPDATE businesses SET notes_due_from = DATE '2027-01-01';
