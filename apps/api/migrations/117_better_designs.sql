-- Better designs (owner, 2026-12-18: "We need to do better with designs and why can't there be clickable links
-- within the design itself?"): more color styles, a photo library per business, and Facebook link cards.

ALTER TABLE marketing_designs DROP CONSTRAINT marketing_designs_theme_check;
ALTER TABLE marketing_designs ADD CONSTRAINT marketing_designs_theme_check
  CHECK (theme IN ('brand','light','dark','warm','fresh','blush','sage','lavender','sunset','ocean','luxe','custom'));

-- The business's own photos for designs. A photo could show a person, so the picture is encrypted like any file.
CREATE TABLE business_photos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  width       integer NOT NULL,
  height      integer NOT NULL,
  mime        text NOT NULL DEFAULT 'image/jpeg' CHECK (mime = 'image/jpeg'),
  jpeg_enc    bytea NOT NULL,
  thumb_enc   bytea NOT NULL,
  added_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX business_photos_business_idx ON business_photos(business_id, created_at DESC);

-- "Make the picture the link on Facebook": Facebook shows a link post as a tappable card with the page's picture.
-- The card's page (/api/social-link/<id>/<secret>) gives Facebook the design (wide) and sends people on to the
-- business's page. Kept after posting, because the post on Facebook keeps pointing here.
CREATE TABLE social_link_cards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  token_enc   text NOT NULL,
  target_enc  text NOT NULL,
  title_enc   text NOT NULL,
  origin      text NOT NULL,
  mime        text NOT NULL DEFAULT 'image/jpeg' CHECK (mime = 'image/jpeg'),
  jpeg_enc    bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX social_link_cards_business_idx ON social_link_cards(business_id);
-- The card the post goes out with on Facebook (set when Post now or Schedule is pressed with the box ticked).
ALTER TABLE marketing_posts ADD COLUMN fb_card_id uuid REFERENCES social_link_cards(id) ON DELETE SET NULL;
