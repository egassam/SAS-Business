-- Marketing designs (social posts, flyers, business cards) made in the design studio.
-- The wording is kept encrypted, like everything people type, in case it names someone.
CREATE TABLE marketing_designs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  format      text NOT NULL CHECK (format IN ('post','story','cover','flyer','card')),
  theme       text NOT NULL CHECK (theme IN ('brand','light','dark','warm','fresh')),
  fields_enc  text NOT NULL,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marketing_designs_business_idx ON marketing_designs(business_id, updated_at DESC);
