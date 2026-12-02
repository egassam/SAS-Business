-- The post planner: social media posts planned by date. The caption and notes are
-- encrypted (people type freely). Business marketing only; never customer details.
CREATE TABLE marketing_posts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  post_date    text NOT NULL CHECK (post_date ~ '^\d{4}-\d{2}-\d{2}$'),
  channels     text[] NOT NULL CHECK (cardinality(channels) > 0 AND channels <@ ARRAY['instagram','facebook','tiktok','google']),
  status       text NOT NULL DEFAULT 'idea' CHECK (status IN ('idea','planned','posted')),
  caption_enc  text NOT NULL,
  notes_enc    text,
  design_id    uuid REFERENCES marketing_designs(id) ON DELETE SET NULL,
  design_kind  text,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marketing_posts_business_idx ON marketing_posts(business_id, post_date);
