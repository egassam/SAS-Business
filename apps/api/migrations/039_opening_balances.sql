-- Balances owed that were carried over from another system (QuickBooks). Each one is
-- an invoice marked `opening`: it can be paid like any invoice and shows in what the
-- client owes, but it is not income here (it was income in the old books), so the
-- accounting reports leave it out. One open carried-over balance per client.
ALTER TABLE invoices ADD COLUMN opening boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX invoices_opening_client_idx ON invoices(client_id) WHERE opening AND state <> 'void';
