-- Review idea 20: "Report a problem", straight to the No SAS Business admin.
CREATE TABLE problem_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  -- The screen's path with every id taken out, like /clients/:id.
  screen text NOT NULL CHECK (length(screen) <= 200),
  -- Encrypted: people may write a client's name even when asked not to.
  message_enc text NOT NULL,
  answer_enc text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','done')),
  answered_by uuid REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX problem_reports_business_idx ON problem_reports(business_id, created_at);
CREATE INDEX problem_reports_state_idx ON problem_reports(state, created_at);

-- Review idea 21: say when a service is down. One row while a service keeps failing (removed when it works again);
-- no business for one everybody shares (card payments through Stripe), the business for its own email.
CREATE TABLE service_failures (
  service text NOT NULL CHECK (service IN ('cards','email')),
  business_id uuid REFERENCES businesses(id) ON DELETE CASCADE,
  fails integer NOT NULL DEFAULT 1,
  first_failed_at timestamptz NOT NULL DEFAULT now(),
  last_failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX service_failures_one ON service_failures (service, COALESCE(business_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- A notice the No SAS Business admin writes for everyone, until it's taken down.
CREATE TABLE platform_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
