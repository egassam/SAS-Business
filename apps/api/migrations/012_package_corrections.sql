-- Corrections to a client's package (wrong number of sessions, wrong value
-- entered, wrong services). The package keeps its history: every correction is
-- recorded with the before and after values, and redemptions are never changed.
ALTER TABLE client_packages ADD COLUMN rate_cents integer CHECK (rate_cents >= 0);

CREATE TABLE package_corrections (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_package_id    uuid NOT NULL REFERENCES client_packages(id),
  sessions_left_before integer NOT NULL,
  sessions_left_after  integer NOT NULL,
  value_left_before    integer NOT NULL,
  value_left_after     integer NOT NULL,
  name_changed         boolean NOT NULL,
  services_changed     boolean NOT NULL,
  corrected_date       text NOT NULL CHECK (corrected_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by           uuid NOT NULL REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX package_corrections_pkg_idx ON package_corrections(client_package_id);
