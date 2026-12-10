import { useRef, useState } from "react";
import { useLocation } from "react-router";
import { CoachPanel, type CoachMessage } from "./CoachPanel";

/**
 * Help on every signed-in screen (owner, 2026-12-10): opens the AI coach, which knows which screen you're on.
 * The conversation stays while you move between screens, and goes on sign out, lock or switching business.
 */
export function HelpButton({ businessId }: { businessId: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<CoachMessage[]>([]);
  const location = useLocation();

  function show() {
    setOpen(true);
    dialog.current?.showModal();
  }
  function close() {
    dialog.current?.close();
  }

  return (
    <>
      <button ref={opener} className="btn btn-secondary" type="button" aria-haspopup="dialog" onClick={show}>
        <span aria-hidden="true">✨ </span>Help
      </button>
      <dialog
        ref={dialog}
        className="help-dialog"
        aria-labelledby="coach-title"
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        {open && (
          <div className="stack">
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn btn-secondary" type="button" onClick={close}>
                Close
              </button>
            </div>
            <CoachPanel businessId={businessId} screen={location.pathname} messages={messages} setMessages={setMessages} headingLevel={1} />
          </div>
        )}
      </dialog>
    </>
  );
}
