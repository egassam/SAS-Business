-- A package sold on a sale that is refunded in full is closed with it (the money went back through the sale's
-- refunds, so nothing more is paid back and nothing counts as kept). Marked so undoing the refund reopens it.
ALTER TABLE client_packages ADD COLUMN closed_by_sale_refund boolean NOT NULL DEFAULT false;

-- Packages already left open on fully refunded sales (owner, 2026-12-15: "it shows as a refund but it's still
-- in her account") are closed now, on the day of the sale's last refund.
UPDATE client_packages cp
   SET closed_at = now(),
       closed_date = (SELECT MAX(f.refund_date) FROM sale_refunds f WHERE f.sale_id = cp.sale_id),
       refunded_cents = GREATEST(cp.price_cents - COALESCE((SELECT SUM(r.value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0), 0),
       kept_cents = 0,
       closed_by_sale_refund = true
 WHERE cp.closed_at IS NULL
   AND cp.sale_id IS NOT NULL
   AND (SELECT s.total_cents FROM sales s WHERE s.id = cp.sale_id) <= (SELECT COALESCE(SUM(f.amount_cents), 0) FROM sale_refunds f WHERE f.sale_id = cp.sale_id)
   AND (SELECT s.total_cents FROM sales s WHERE s.id = cp.sale_id) > 0;
