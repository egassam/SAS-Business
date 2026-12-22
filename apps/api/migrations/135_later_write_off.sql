-- Writing off a "Card, charge later" that is never paid (loose end 14(a)): it leaves the list and what the client owes,
-- and goes in the books as a bad debt on that day. It can be put back if the client pays after all.
ALTER TABLE later_charges DROP CONSTRAINT later_charges_status_check;
ALTER TABLE later_charges ADD CONSTRAINT later_charges_status_check CHECK (status IN ('open','paid','written_off'));
ALTER TABLE later_charges
  ADD COLUMN written_off_on text CHECK (written_off_on ~ '^\d{4}-\d{2}-\d{2}$'),
  ADD COLUMN written_off_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT later_charges_written_off_check CHECK ((status = 'written_off') = (written_off_on IS NOT NULL));
