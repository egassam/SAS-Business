-- A gift certificate email is sent once: only one send of a certificate can be under way at a time
-- (the background job and the sale that made it could both send it, 2026-12-08).
-- Sends left "sending" by a stopped server count as failed, so the job can try again.
UPDATE email_log SET status = 'failed', error = 'Interrupted before it finished.'
  WHERE kind = 'gift' AND status = 'sending';
CREATE UNIQUE INDEX email_log_gift_sending_idx ON email_log(gift_id) WHERE kind = 'gift' AND status = 'sending';
