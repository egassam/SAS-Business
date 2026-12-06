-- Emergency (break-glass) access, HIPAA 164.312(a)(2)(ii). Each provider sees only
-- their own clients. In an emergency (covering for an absent provider, a client who
-- needs care now) a provider can open another provider's client for a few hours:
-- they give a reason and their password, owners and admins are emailed, every view
-- is recorded, and an owner or admin reviews each use afterwards.
CREATE TABLE emergency_access (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id),
  reason       text NOT NULL CHECK (reason IN ('covering','urgent_care','client_request','other')),
  -- The person's own words (optional; required for 'other'). Encrypted: it may name the client.
  note_enc     text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ended_at     timestamptz,
  ended_by     uuid REFERENCES users(id),
  reviewed_at  timestamptz,
  reviewed_by  uuid REFERENCES users(id),
  review       text CHECK (review IN ('appropriate','follow_up')),
  CHECK (expires_at > started_at),
  CHECK ((reviewed_at IS NULL) = (review IS NULL))
);
-- The access check: this person, this client, still open.
CREATE INDEX emergency_access_open_idx ON emergency_access(client_id, user_id, expires_at) WHERE ended_at IS NULL;
CREATE INDEX emergency_access_business_idx ON emergency_access(business_id, started_at DESC);
