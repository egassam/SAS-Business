-- Where a service happens (owner, 2026-12-24): at the client's address, at the business, or by phone or video.
-- Everything starts at the client's address, as before. Used only where Job addresses is on.
ALTER TABLE services ADD COLUMN place text NOT NULL DEFAULT 'client' CHECK (place IN ('client','business','remote'));
-- Kept on the visit as it was booked: changing the service later leaves booked visits alone.
ALTER TABLE appointments ADD COLUMN place text NOT NULL DEFAULT 'client' CHECK (place IN ('client','business','remote'));
