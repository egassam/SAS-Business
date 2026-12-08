-- How clients may reach the business by phone: call, text only, or call or text (owner, 2026-12-08:
-- "I only accept text"). Client emails and pages say "call", "text" or "call or text" to match.
ALTER TABLE businesses ADD COLUMN phone_contact text NOT NULL DEFAULT 'call' CHECK (phone_contact IN ('call','text','both'));
