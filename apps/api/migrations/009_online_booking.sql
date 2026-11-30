-- Online booking: a public page where clients book open times themselves.
ALTER TABLE businesses
  ADD COLUMN booking_enabled         boolean NOT NULL DEFAULT false,
  ADD COLUMN booking_slug            text UNIQUE CHECK (booking_slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  ADD COLUMN booking_days_ahead      integer NOT NULL DEFAULT 60 CHECK (booking_days_ahead BETWEEN 1 AND 365),
  ADD COLUMN booking_notice_hours    integer NOT NULL DEFAULT 12 CHECK (booking_notice_hours BETWEEN 0 AND 168),
  ADD COLUMN booking_buffer_minutes  integer NOT NULL DEFAULT 15 CHECK (booking_buffer_minutes BETWEEN 0 AND 120);
ALTER TABLE services ADD COLUMN bookable boolean NOT NULL DEFAULT true;
ALTER TABLE appointments ADD COLUMN source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','online','import'));
