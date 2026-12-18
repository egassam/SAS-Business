-- "Make the picture the link on Facebook" is chosen in the post form and kept with the post (owner, 2026-12-18),
-- with the link from the caption the picture opens (encrypted, like the caption).
ALTER TABLE marketing_posts
  ADD COLUMN fb_link_card    boolean NOT NULL DEFAULT false,
  ADD COLUMN fb_link_url_enc text;
