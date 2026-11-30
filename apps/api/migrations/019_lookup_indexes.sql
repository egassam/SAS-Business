-- Indexes for lookups that run on every receipt, sales list, client page and
-- note, so they stay fast as sales and notes grow. (Sales are not split by
-- month: seven tables point at a sale, and these indexes with the existing
-- (business_id, sale_date) index keep sales fast at large sizes.)
CREATE INDEX sale_lines_sale_idx ON sale_lines(sale_id);
CREATE INDEX sale_payments_sale_idx ON sale_payments(sale_id);
CREATE INDEX sale_payments_gift_idx ON sale_payments(gift_certificate_id) WHERE gift_certificate_id IS NOT NULL;
CREATE INDEX sale_payments_package_idx ON sale_payments(client_package_id) WHERE client_package_id IS NOT NULL;
CREATE INDEX sales_client_idx ON sales(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX package_redemptions_sale_idx ON package_redemptions(sale_id);
CREATE INDEX package_refunds_package_idx ON package_refunds(client_package_id);
CREATE INDEX client_packages_sale_idx ON client_packages(sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX gift_certificates_sale_idx ON gift_certificates(sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX gift_redemptions_sale_idx ON gift_redemptions(sale_id);
CREATE INDEX soap_notes_business_idx ON soap_notes(business_id);
CREATE INDEX soap_addenda_note_idx ON soap_addenda(note_id);
CREATE INDEX email_log_client_idx ON email_log(client_id) WHERE client_id IS NOT NULL;
