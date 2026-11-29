-- Per-business branding. The logo is stored as image bytes (PNG, JPEG or WebP;
-- never SVG, which can carry scripts) and served only to members.
ALTER TABLE businesses
  ADD COLUMN display_name  text,
  ADD COLUMN brand_color   text CHECK (brand_color ~ '^#[0-9a-f]{6}$'),
  ADD COLUMN logo          bytea,
  ADD COLUMN logo_mime     text CHECK (logo_mime IN ('image/png','image/jpeg','image/webp')),
  ADD COLUMN logo_version  integer NOT NULL DEFAULT 0;
