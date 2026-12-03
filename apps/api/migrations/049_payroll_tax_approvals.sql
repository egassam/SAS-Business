-- Each business (its owner or accountant) approves each version of the tax tables
-- before a pay run uses them. A corrected version (new revision) asks again.
CREATE TABLE payroll_tax_approvals (
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  table_id      text NOT NULL,
  revision      integer NOT NULL,
  approved_by   uuid NOT NULL REFERENCES users(id),
  approved_role text NOT NULL,
  approved_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, table_id)
);
