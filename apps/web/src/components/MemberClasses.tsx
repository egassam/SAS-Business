import { useCallback, useEffect, useId, useState } from "react";
import { formatCents, formatMinute, ownEmailNote, type VisitEmailResult } from "@sas/core";
import { ApiError } from "../lib/api";
import type { MemberClassActions, MemberClasses as View } from "../lib/classes";
import { longDate } from "../lib/dates";
import { Alert } from "./Alert";

/** Classes shown in the client portal before "Show all". */
const FEW = 5;

type Message = { kind: "success" | "error"; text: string } | null;

/**
 * The member's page: group classes (owner, 2026-12-11). Book a class for anyone on the membership, join the
 * waitlist when it's full, and cancel (not within the business's hours before class: they call then).
 * `covered`: inside the client portal, for adults on a membership someone else pays for (owner, 2026-12-23).
 */
export function MemberClasses({ actions, people, phone, start = null, covered, onError }: { actions: MemberClassActions; people: Array<{ id: string; name: string }>; phone: string; start?: View | null; covered?: "alone" | "nested"; onError?: (err: unknown) => boolean }) {
  const id = useId();
  const [data, setData] = useState<View | null>(start);
  const [picked, setWho] = useState("");
  const who = people.length === 1 ? people[0]!.id : picked;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [all, setAll] = useState(false);
  const [full, setFull] = useState<string | null>(null);

  const load = useCallback(() => {
    actions.view().then(setData).catch((e) => {
      if (!onError?.(e)) setData({ offered: false });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions]);
  // The portal already has them.
  useEffect(() => {
    if (!start) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  if (!data || !data.offered) return null;
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "";
  const mine = data.sessions.flatMap((s) => s.bookings.map((b) => ({ s, b })));

  // Inside the portal, the next few, so the rest of the page stays close.
  const shown = covered && !all ? data.sessions.slice(0, FEW) : data.sessions;

  /** Whether the email went to whoever is booked, and why not. */
  const emailed = (r: VisitEmailResult | null) => (people.length === 1 ? ownEmailNote(r) : r?.emailed ? "They were emailed about it." : r ? "They couldn't be emailed about it, so please let them know." : "");

  async function book(classId: string, date: string, waitlist = false) {
    if (!who) return setMessage({ kind: "error", text: "Choose who is coming." });
    setBusy(true);
    setMessage(null);
    try {
      const r = await actions.book({ memberId: who, classId, date, waitlist });
      setFull(null);
      setMessage({ kind: "success", text: r.status === "waitlist" ? "You're on the waitlist. If a spot opens, it's yours and you'll get an email." : `Booked. ${emailed(r.email)}` });
      load();
    } catch (e) {
      if (onError?.(e)) return;
      if (e instanceof ApiError && e.code === "full") setFull(`${classId}|${date}`);
      else setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't book it. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function cancel(bookingId: string) {
    setBusy(true);
    setMessage(null);
    try {
      const r = await actions.cancel(bookingId);
      setMessage({ kind: "success", text: `Cancelled. ${emailed(r.email)}` });
      load();
    } catch (e) {
      if (onError?.(e)) return;
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't cancel it. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const rules = [
    data.usesVisit ? "Each class uses one of your visits." : null,
    data.cancelHours > 0 ? `Cancel at least ${data.cancelHours} hour${data.cancelHours === 1 ? "" : "s"} before class.` : null,
    data.lateAction === "fee" ? `A late cancel or no-show costs ${formatCents(data.lateFeeCents)}${covered ? ", charged to the person who pays for the membership" : ""}.` : data.lateAction === "visit" ? "A late cancel or no-show uses a visit." : null,
    data.maxBooked > 0 ? `Up to ${data.maxBooked} class${data.maxBooked === 1 ? "" : "es"} booked at a time.` : null,
  ].filter(Boolean);

  const Box = covered ? "div" : "section";
  const Heading = covered === "nested" ? "h4" : "h3";
  return (
    <Box className={covered ? "stack" : "card stack"} aria-labelledby={covered ? undefined : `${id}-title`}>
      {!covered && <h2 id={`${id}-title`}>Classes</h2>}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!data.included ? (
        <p>Classes aren't part of your membership. Ask the front desk about adding them or booking as a drop-in.</p>
      ) : (
        <>
          {rules.length > 0 && <p className="hint">{rules.join(" ")}</p>}
          {people.length > 1 && (
            <div className="field">
              <label htmlFor={`${id}-who`}>Who is coming</label>
              <select id={`${id}-who`} value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="">Choose a person</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {mine.length > 0 && (
            <div className="stack" style={{ gap: "0.5rem" }}>
              <Heading>Booked</Heading>
              <ul className="plain-list stack" aria-label="Your classes">
                {mine.map(({ s, b }) => (
                  <li key={b.id} className="stack" style={{ gap: "0.25rem" }}>
                    <span>
                      <strong>{s.name}</strong>, {longDate(s.date)} at {formatMinute(s.startMinute)}
                      {people.length > 1 ? ` · ${nameOf(b.memberId)}` : ""}
                      {b.status === "waitlist" ? " · On the waitlist" : ""}
                    </span>
                    {b.status === "booked" && s.pastCutoff ? (
                      <span className="hint">It's too close to class to cancel here. Please call {phone || "the front desk"}.</span>
                    ) : (
                      <div className="row">
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => cancel(b.id)}>
                          {b.status === "waitlist" ? "Leave the waitlist" : "Cancel"}
                          <span className="visually-hidden">
                            {" "}
                            {s.name} on {longDate(s.date)}
                          </span>
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Heading>Coming up</Heading>
          {data.sessions.length === 0 ? (
            <p className="muted">No classes in the next {data.daysAhead} days.</p>
          ) : (
            <ul className="plain-list stack" aria-label="Classes coming up">
              {shown.map((s) => {
                const key = `${s.classId}|${s.date}`;
                const label = `${s.name} on ${longDate(s.date)} at ${formatMinute(s.startMinute)}`;
                const taken = who ? s.bookings.some((b) => b.memberId === who) : false;
                return (
                  <li key={key} className="stack" style={{ gap: "0.25rem" }}>
                    <span>
                      <strong>{s.name}</strong> · {longDate(s.date)} at {formatMinute(s.startMinute)} · {s.durationMinutes} min{s.instructor ? ` with ${s.instructor}` : ""}
                    </span>
                    <span className="hint" style={{ display: "block" }}>{s.spotsLeft > 0 ? `${s.spotsLeft} spot${s.spotsLeft === 1 ? "" : "s"} left` : `Full${s.waiting ? ` · ${s.waiting} waiting` : ""}`}</span>
                    {full === key && <Alert kind="info">This class is full. Join the waitlist?</Alert>}
                    {!taken && (
                      <div className="row">
                        {full === key || s.spotsLeft === 0 ? (
                          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => book(s.classId, s.date, true)}>
                            Join the waitlist<span className="visually-hidden"> for {label}</span>
                          </button>
                        ) : (
                          <button type="button" className="btn" disabled={busy} onClick={() => book(s.classId, s.date)}>
                            Book<span className="visually-hidden"> {label}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {shown.length < data.sessions.length && (
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={() => setAll(true)}>
                Show all {data.sessions.length} classes
              </button>
            </div>
          )}
        </>
      )}
    </Box>
  );
}
