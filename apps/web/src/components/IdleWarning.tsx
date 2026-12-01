import { useEffect, useRef, useState } from "react";
import { api, onApiActivity } from "../lib/api";
import { useSession } from "../lib/session";

const WARN_BEFORE_MS = 2 * 60 * 1000;

/**
 * HIPAA automatic logoff: the server ends a session after its idle limit. Two
 * minutes before that, this dialog gives the person a chance to stay signed in
 * (WCAG 2.2.1 Timing Adjustable).
 */
export function IdleWarning() {
  const { me, signOut, lock } = useSession();
  const hasPin = me?.user.hasPin ?? false;
  const dialog = useRef<HTMLDialogElement>(null);
  const [lastActivity, setLastActivity] = useState(Date.now());
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const idleMs = (me?.sessionIdleMinutes ?? 15) * 60 * 1000;

  useEffect(() => onApiActivity(() => setLastActivity(Date.now())), []);

  useEffect(() => {
    if (!me) return;
    const timer = window.setInterval(() => {
      const left = idleMs - (Date.now() - lastActivity);
      if (left <= 0) {
        dialog.current?.close();
        if (hasPin) void lock();
        else void signOut("You were signed out after a period of inactivity to protect your information.");
      } else if (left <= WARN_BEFORE_MS) {
        setSecondsLeft(Math.ceil(left / 1000));
        if (!dialog.current?.open) dialog.current?.showModal();
      } else {
        setSecondsLeft(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [me, idleMs, lastActivity, signOut, lock, hasPin]);

  async function staySignedIn() {
    await api("/api/auth/me").catch(() => {});
    dialog.current?.close();
  }

  if (!me) return null;
  const minutes = secondsLeft === null ? 0 : Math.floor(secondsLeft / 60);
  const seconds = secondsLeft === null ? 0 : secondsLeft % 60;
  return (
    <dialog ref={dialog} aria-labelledby="idle-title" aria-describedby="idle-desc">
      <h2 id="idle-title">Are you still there?</h2>
      <p id="idle-desc">
        To protect your information, {hasPin ? "No Sass Business will lock" : "you will be signed out"} in{" "}
        <strong>
          {minutes > 0 ? `${minutes} minute${minutes === 1 ? "" : "s"} ` : ""}
          {seconds} second{seconds === 1 ? "" : "s"}
        </strong>
        .
      </p>
      <div className="row">
        <button className="btn" onClick={staySignedIn} autoFocus>
          Stay signed in
        </button>
        <button className="btn btn-secondary" onClick={() => { dialog.current?.close(); void signOut(); }}>
          Sign out now
        </button>
      </div>
    </dialog>
  );
}
