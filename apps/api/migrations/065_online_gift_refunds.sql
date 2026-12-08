-- Refunding an online gift certificate order in one step (owner, 2026-12-08): the card is refunded
-- through Stripe, the refund is recorded on the sale, and the certificate is voided.
ALTER TABLE online_gift_orders
  ADD COLUMN refunded_at      timestamptz,
  ADD COLUMN stripe_refund_id text;
-- A certificate voided because its order was refunded: the money went back through the sale's
-- refund, so the void pays nothing back itself and nothing of it counts as earned.
ALTER TABLE gift_certificates ADD COLUMN voided_by_order_refund boolean NOT NULL DEFAULT false;
