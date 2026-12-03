-- A business may keep using last year's state tax tables when the state hasn't
-- published new ones (revision 0, carried_from = the earlier set, like 'IL-2026').
ALTER TABLE payroll_tax_approvals ADD COLUMN carried_from text;
