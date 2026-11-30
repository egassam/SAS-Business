-- No-shows and late cancellations, one per visit (an appointment and a date).
-- Holds ids and dates only; the client's identity stays encrypted in clients.
-- A late cancellation also cancels the visit (as "Cancel this visit" does);
-- a no-show keeps the visit on the schedule, marked.
CREATE TABLE visit_outcomes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  appointment_id  uuid NOT NULL REFERENCES appointments(id),
  client_id       uuid NOT NULL REFERENCES clients(id),
  visit_date      text NOT NULL CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  kind            text NOT NULL CHECK (kind IN ('no_show', 'late_cancel')),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (appointment_id, visit_date)
);
CREATE INDEX visit_outcomes_client_idx ON visit_outcomes(client_id);
CREATE INDEX visit_outcomes_business_date_idx ON visit_outcomes(business_id, visit_date);
