-- Posting straight to Facebook and Instagram (owner, 2026-12-17). No SAS Business's Meta app keys are set by the
-- platform admin; each business's owner connects one Facebook Page (and the Instagram account linked to it).
-- Tokens, ids and names are encrypted. Posts hold business marketing only, never client details.
ALTER TABLE platform_settings
  ADD COLUMN meta_app_id text,
  ADD COLUMN meta_app_secret_enc text;

CREATE TABLE social_accounts (
  business_id     uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  page_id_enc     text NOT NULL,
  page_name_enc   text NOT NULL,
  page_token_enc  text NOT NULL,
  ig_user_id_enc  text,
  ig_username_enc text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','needs_login')),
  connected_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  connected_at    timestamptz NOT NULL DEFAULT now()
);

-- A sign-in with Facebook on its way (10 minutes), and the Pages to choose from when there are several.
CREATE TABLE social_connect_states (
  state_hash   text PRIMARY KEY,
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  pages_enc    text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE marketing_posts
  ADD COLUMN publish_status     text CHECK (publish_status IN ('scheduled','publishing','published','failed')),
  ADD COLUMN publish_at         timestamptz,
  ADD COLUMN publish_to         text[] NOT NULL DEFAULT '{}' CHECK (publish_to <@ ARRAY['facebook','instagram']),
  ADD COLUMN publish_error_enc  text,
  ADD COLUMN publish_started_at timestamptz,
  ADD COLUMN published_at       timestamptz,
  ADD COLUMN publish_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN fb_post_id         text,
  ADD COLUMN ig_media_id        text;
CREATE INDEX marketing_posts_publish_idx ON marketing_posts(publish_at) WHERE publish_status IN ('scheduled','publishing');

-- The picture for a post on its way: Meta fetches it from a link (post id and secret) only it is given; deleted once posted.
CREATE TABLE social_post_images (
  post_id    uuid PRIMARY KEY REFERENCES marketing_posts(id) ON DELETE CASCADE,
  token_enc  text NOT NULL,
  origin     text NOT NULL,
  jpeg_enc   bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
