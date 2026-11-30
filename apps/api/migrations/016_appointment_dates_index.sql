-- Finds a business's one-time visits by date without reading its whole history.
CREATE INDEX appointments_business_date_idx ON appointments(business_id, start_date) WHERE cancelled_at IS NULL;
