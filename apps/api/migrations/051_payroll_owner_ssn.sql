-- A sole owner who pays only contractors may use their Social Security number as the
-- business's tax ID (on 1099-NECs). Paying employees needs an EIN (Form 941, W-2s).
-- The number stays in ein_enc (encrypted); this says which kind it is.
ALTER TABLE payroll_settings ADD COLUMN tax_id_kind text NOT NULL DEFAULT 'ein' CHECK (tax_id_kind IN ('ein', 'ssn'));
