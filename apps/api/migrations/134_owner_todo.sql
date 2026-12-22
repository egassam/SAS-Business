-- "Your to-do" (the ideas list, 2026-12-18): which of No SAS Business's outside steps its admin ticked off by hand.
-- The list itself is in packages/core/src/owner-todo.ts. No client information.
CREATE TABLE platform_todos (
  id       text PRIMARY KEY,
  done_at  timestamptz NOT NULL DEFAULT now(),
  done_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
