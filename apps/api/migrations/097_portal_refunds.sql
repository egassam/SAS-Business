-- Refunding a fee paid in the client portal (owner, 2026-12-14): full or part, back to the card
-- through the business's Stripe account. Each refund row names the portal payment it came from.
ALTER TABLE sale_refunds ADD COLUMN portal_fee_payment_id uuid REFERENCES portal_fee_payments(id);
