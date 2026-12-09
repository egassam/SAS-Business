-- The business's cancellation policy: written from its fee settings (no_show_fee_cents,
-- late_cancel_fee_cents, late_cancel_hours) plus this optional note in the owner's own
-- words. Shown on the booking page, business page, change-or-cancel page, website and
-- appointment emails. Not health information.
ALTER TABLE businesses
  ADD COLUMN cancel_policy_note text CHECK (char_length(cancel_policy_note) <= 1000);
