import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LONG_SHIFT_HOURS, SHORT_BREAK_MINUTES } from "@sas/core";
import { ApiError } from "../lib/api";
import { dayIn, shortDate, timeIn, todayIn } from "../lib/dates";
import { timeClock, type ClockAction, type MyClock } from "../lib/timeClock";
import { Alert } from "./Alert";

const SAID: Record<ClockAction, string> = {
  in: "You're clocked in.",
  out: "You're clocked out.",
  paid_break: "Your paid break started.",
  unpaid_break: "Your unpaid break started.",
  end_break: "Your break is over. You're back on the clock.",
};

/** Clock in and out (review idea 19): on the home screen for people whose clock is on, and at the top of Time clock. */
export function TimeClockCard({ businessId, timezone, card, onChange }: { businessId: string; timezone?: string; card?: boolean; onChange?: () => void }) {
  const [s, setS] = useState<MyClock | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    timeClock.mine(businessId).then(setS).catch(() => setS(null));
  }, [businessId]);
  if (!s || (!s.on && card)) return null;

  async function tap(action: ClockAction) {
    setBusy(true);
    setMsg(null);
    try {
      setS(await timeClock.tap(businessId, action));
      setMsg({ kind: "success", text: SAID[action] });
      onChange?.();
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof ApiError ? err.message : "It didn't go through. Try again." });
      // Tapped on another device: show where it stands now.
      timeClock.mine(businessId).then(setS).catch(() => {});
    } finally {
      setBusy(false);
      // The button that was tapped is replaced by others.
      title.current?.focus();
    }
  }
  const now = s.current;
  const when = (iso: string) => `${dayIn(iso, timezone) === todayIn(timezone) ? "" : `${shortDate(dayIn(iso, timezone))} `}${timeIn(iso, timezone)}`;
  const button = (action: ClockAction, label: string, main?: boolean) => (
    <button key={action} type="button" className={main ? "btn" : "btn btn-secondary"} disabled={busy} onClick={() => tap(action)}>
      {label}
    </button>
  );
  return (
    <section className="card stack" aria-labelledby="time-clock-title">
      <h2 id="time-clock-title" ref={title} tabIndex={-1} style={{ margin: 0 }}>
        {card ? "Time clock" : "Your time"}
      </h2>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {!s.on ? (
        <p style={{ margin: 0 }}>{s.manages ? "The clock isn't on for you. Turn it on for people below." : "The time clock isn't on for you. The owner turns it on for people paid by the hour."}</p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            {!now ? "You're not clocked in." : now.break ? `On ${now.break.paid ? "a paid" : "an unpaid"} break since ${when(now.break.startedAt)}. Clocked in at ${when(now.startedAt)}.` : `Clocked in since ${when(now.startedAt)}.`}
          </p>
          {now && Date.now() - Date.parse(now.startedAt) > LONG_SHIFT_HOURS * 3600_000 && (
            <Alert kind="info">You&rsquo;ve been clocked in for over {LONG_SHIFT_HOURS} hours. If you forgot to clock out, clock out now and ask the owner to fix the time.</Alert>
          )}
          <div className="row">
            {!now && button("in", "Clock in", true)}
            {now?.break && button("end_break", "End break", true)}
            {now && button("out", "Clock out", !now.break)}
            {now && !now.break && [button("unpaid_break", "Start unpaid break"), button("paid_break", "Start paid break")]}
          </div>
          {now && !now.break && !card && <p className="hint" style={{ margin: 0 }}>A break of {SHORT_BREAK_MINUTES} minutes or less is always paid (federal law).</p>}
          {card && <Link to="/time-clock">Your hours</Link>}
        </>
      )}
    </section>
  );
}
