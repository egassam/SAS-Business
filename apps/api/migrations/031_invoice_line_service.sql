-- Invoice lines name the service (from the business's services, or typed for
-- anything else) and the date it was done. The service's name is also kept in
-- the encrypted description, so a renamed or removed service never changes a sent invoice.
ALTER TABLE invoice_lines
  ADD COLUMN service_id   uuid REFERENCES services(id) ON DELETE SET NULL,
  ADD COLUMN service_date text CHECK (service_date ~ '^\d{4}-\d{2}-\d{2}$');
