-- Signed-in devices: each session keeps a short device name ("Chrome on Android
-- phone", never the full User-Agent) and the address it signed in from, both
-- encrypted, so a person can see where they are signed in and sign out the rest.
ALTER TABLE sessions
  ADD COLUMN device_enc text,
  ADD COLUMN ip_enc text;
