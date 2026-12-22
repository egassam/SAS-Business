-- The ideas list (2026-12-18). Parts of the More menu this business has turned off (memberships, classes, check_in,
-- intake, email); businesses already here keep everything on. And the Getting started checklist: the steps the owner
-- marked "I don't need this", and whether the card is hidden from the home screen. No client information in either.
ALTER TABLE businesses
  ADD COLUMN menu_off text[] NOT NULL DEFAULT '{}',
  ADD COLUMN setup_skipped text[] NOT NULL DEFAULT '{}',
  ADD COLUMN setup_hidden boolean NOT NULL DEFAULT false;
