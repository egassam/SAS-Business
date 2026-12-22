-- Review ideas 16 and 17 (docs/REVIEW_IDEAS.md): say why each bank line was matched or sorted, and don't do again what
-- someone undid.
ALTER TABLE bank_lines
  -- match: same amount already in the books. transfer: paired with the other account's line. rule: a saved rule. hand: a person.
  ADD COLUMN how text CHECK (how IN ('match','transfer','rule','hand')),
  -- Someone undid what the app did by itself: it's left for them, and only suggested.
  ADD COLUMN auto_off boolean NOT NULL DEFAULT false;
UPDATE bank_lines SET how = CASE WHEN rule_id IS NOT NULL THEN 'rule' WHEN status IN ('sorted','ignored') THEN 'hand' END WHERE status <> 'open';
