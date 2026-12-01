-- No-show and late-cancel fees. The business sets the amounts (0 = no fee) and
-- how close to the visit a cancellation counts as late. Marking a no-show or a
-- late cancellation can record the fee as owed by the client; it is then paid
-- through checkout (a "fee" line linked to the visit) or waived.
ALTER TABLE businesses
  ADD COLUMN no_show_fee_cents integer NOT NULL DEFAULT 0 CHECK (no_show_fee_cents BETWEEN 0 AND 100000),
  ADD COLUMN late_cancel_fee_cents integer NOT NULL DEFAULT 0 CHECK (late_cancel_fee_cents BETWEEN 0 AND 100000),
  ADD COLUMN late_cancel_hours integer NOT NULL DEFAULT 24 CHECK (late_cancel_hours BETWEEN 1 AND 168);

ALTER TABLE visit_outcomes
  ADD COLUMN fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  ADD COLUMN fee_status text NOT NULL DEFAULT 'none' CHECK (fee_status IN ('none','owed','paid','waived')),
  ADD COLUMN fee_sale_id uuid REFERENCES sales(id),
  ADD COLUMN fee_closed_by uuid REFERENCES users(id),
  ADD COLUMN fee_closed_at timestamptz,
  ADD CONSTRAINT visit_outcomes_fee_check CHECK ((fee_status = 'none') = (fee_cents = 0) AND (fee_status = 'paid') = (fee_sale_id IS NOT NULL));
CREATE INDEX visit_outcomes_fee_owed_idx ON visit_outcomes(client_id) WHERE fee_status = 'owed';

ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_kind_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_kind_check CHECK (kind IN ('service','product','custom','package','gift','fee'));
ALTER TABLE sale_lines ADD COLUMN visit_outcome_id uuid REFERENCES visit_outcomes(id);
CREATE UNIQUE INDEX sale_lines_fee_once_idx ON sale_lines(visit_outcome_id) WHERE visit_outcome_id IS NOT NULL;
