import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { rememberBusiness } from "../lib/business";
import type { BusinessSummary } from "../lib/api";

/**
 * The business name at the top, for someone in two or more businesses (owner, 2026-12-10: "Tap the
 * business name"): tapping it lists their businesses to switch to. Switching reloads the app, so
 * nothing from the other business stays on screen.
 */
export function BusinessSwitcher({ businesses, currentId, children }: { businesses: BusinessSummary[]; currentId: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  function choose(id: string) {
    setOpen(false);
    if (id === currentId) return;
    rememberBusiness(id);
    window.location.assign("/");
  }

  return (
    <div className="switcher" ref={box}>
      <button ref={button} type="button" className="brand switcher-button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
        {children}
        <span className="visually-hidden">: switch business</span>
        <span aria-hidden="true" className="switcher-caret">▾</span>
      </button>
      {open && (
        <div id={listId} className="switcher-panel card">
          <p className="hint" style={{ margin: 0 }}>Your businesses</p>
          <ul className="switcher-list">
            {businesses.map((b) => (
              <li key={b.id}>
                <button type="button" className="switcher-item" aria-current={b.id === currentId ? "true" : undefined} onClick={() => choose(b.id)}>
                  <span>{b.name}</span>
                  {b.id === currentId ? <span className="hint">Open now</span> : b.closed ? <span className="hint">Closed</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
