import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { guideForPath } from "@sas/core";
import { HelpContext, useHelp } from "../lib/help";
import { CoachPanel, type CoachMessage } from "./CoachPanel";

/** The guide's text for a screen, a few sentences to a paragraph so it reads easily on a phone. */
function paragraphs(text: string, each = 3): string[] {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z"(])/);
  const out: string[] = [];
  for (let i = 0; i < sentences.length; i += each) out.push(sentences.slice(i, i + each).join(" "));
  return out;
}

/**
 * Help on every signed-in screen (owner, 2026-12-10): opens the AI coach, which knows which screen you're on.
 * The conversation stays while you move between screens, and goes on sign out, lock or switching business.
 * The "?" beside a screen's title (ideas list, 2026-12-18) opens the same window with how that screen works on top.
 */
export function HelpProvider({ businessId, children }: { businessId: string | null; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [about, setAbout] = useState(false);
  const [messages, setMessages] = useState<CoachMessage[]>([]);
  const location = useLocation();

  useEffect(() => setMessages([]), [businessId]);

  const show = useCallback((from: HTMLElement | null, aboutScreen: boolean) => {
    opener.current = from;
    setAbout(aboutScreen);
    setOpen(true);
    dialog.current?.showModal();
  }, []);
  const close = () => dialog.current?.close();
  const guide = about ? guideForPath(location.pathname) : undefined;
  const [first, ...rest] = guide ? paragraphs(guide.text) : [];

  return (
    <HelpContext.Provider value={businessId ? show : null}>
      {children}
      {businessId && (
        <dialog
          ref={dialog}
          className="help-dialog"
          aria-labelledby={guide ? "guide-title" : "coach-title"}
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
              {guide && (
                <section className="card stack" aria-labelledby="guide-title">
                  <h1 id="guide-title" style={{ margin: 0 }}>
                    {guide.title}
                  </h1>
                  <p>{first}</p>
                  {rest.length > 0 && (
                    <details>
                      <summary>Read more</summary>
                      <div className="stack" style={{ marginTop: "0.75rem" }}>
                        {rest.map((p, i) => (
                          <p key={i}>{p}</p>
                        ))}
                      </div>
                    </details>
                  )}
                </section>
              )}
              <CoachPanel businessId={businessId} screen={location.pathname} messages={messages} setMessages={setMessages} headingLevel={guide ? 2 : 1} />
              <p style={{ margin: 0 }}>
                Something not working?{" "}
                <Link to="/report-problem" state={{ from: location.pathname }} onClick={close}>
                  Report a problem
                </Link>
              </p>
            </div>
          )}
        </dialog>
      )}
    </HelpContext.Provider>
  );
}

/** Help in the top bar. */
export function HelpButton() {
  const help = useHelp();
  if (!help) return null;
  return (
    <button className="btn btn-secondary" type="button" aria-haspopup="dialog" onClick={(e) => help(e.currentTarget, false)}>
      <span aria-hidden="true">✨ </span>Help
    </button>
  );
}
