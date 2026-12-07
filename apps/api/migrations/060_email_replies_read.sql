-- Whether someone reads replies to the business's sending address. When not (a send-only address
-- such as info@ with no mailbox), client emails say to call instead of "reply to this email".
ALTER TABLE businesses ADD COLUMN email_replies_read boolean NOT NULL DEFAULT true;
