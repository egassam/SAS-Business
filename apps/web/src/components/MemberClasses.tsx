import { useCallback, useEffect, useState } from "react";
import { formatCents, formatMinute } from "@sas/core";
import { ApiError } from "../lib/api";
import { memberClasses, type MemberClasses as View } from "../lib/classes";
import { longDate } from "../lib/dates";
import type { MemberView } from "../lib/memberships";
import { Alert } from "./Alert";

type Message = { kind: "success" | "error"; text: string } | null;

/**
 * The member's page: group classes (owner, 2026-12-11). Book a class for anyone on the membership, join the
 * waitlist when it's full, and cancel (not within the business's hours before class: they call then).
 */
export function MemberClasses({ token, view }: { token: string; view: MemberView }) {
  const [data, setData] = useState<View | null>(null);
  const [who, setWho] = useState(view.people.length === 1 ? view.people[0]!.id : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [full, setFull] = useState<string | null>(null);

  const load = useCallback(() => {
    memberClasses.view(token).then(setData).catch(() => setData({ offered: false }));
  }, [token]);
  useEffect(load, [load]);

  if (!data || !data.offered) return null;
  const nameOf = (id: string) => view.people.find((p) => p.id === id)?.name ?? "";
  const mine = data.sessions.flatMap((s) => s.bookings.map((b) => ({ s, b })));

  async function book(classId: string, date: string, waitlist = false) {
    if (!who) return setMessage({ kind: "error", text: "Choose who is coming." });
    setBusy(true);
    setMessage(null);
    try {
      const r = await memberClasses.book(token, { memberId: who, classId, date, waitlist });
      setFull(null);
      setMessage({ kind: "success", text: r.status === "waitlist" ? "You're on the waitlist. If a spot opens, it's yours and you'll get an email." : "Booked. A confirmation is on its way by email." });
      load();
    } catch (e) {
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
      await memberClasses.cancel(token, bookingId);
      setMessage({ kind: "success", text: "Cancelled." });
      load();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't cancel it. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const rules = [
    data.usesVisit ? "Each class uses one of your visits." : null,
    data.cancelHours > 0 ? `Cancel at least ${data.cancelHours} hour${data.cancelHours === 1 ? "" : "s"} before class.` : null,
    data.lateAction === "fee" ? `A late cancel or no-show costs ${formatCents(data.lateFeeCents)}.` : data.lateAction === "visit" ? "A late cancel or no-show uses a visit." : null,
    data.maxBooked > 0 ? `Up to ${data.maxBooked} class${data.maxBooked === 1 ? "" : "es"} booked at a time.` : null,
  ].filter(Boolean);

  return (
    <section className="card stack" aria-labelledby="mp-classes">
      <h2 id="mp-classes">Classes</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!data.included ? (
        <p>Classes aren't part of your membership. Ask the front desk about adding them or booking as a drop-in.</p>
      ) : (
        <>
          {rules.length > 0 && <p className="hint">{rules.join(" ")}</p>}
          {view.people.length > 1 && (
            <div className="field">
              <label htmlFor="mc-who">Who is coming</label>
              <select id="mc-who" value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="">Choose a person</option>
                {view.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {mine.length > 0 && (
            <div className="stack" style={{ gap: "0.5rem" }}>
              <h3>Booked</h3>
              <ul className="plain-list stack" aria-label="Your classes">
                {mine.map(({ s, b }) => (
                  <li key={b.id} className="stack" style={{ gap: "0.25rem" }}>
                    <span>
                      <strong>{s.name}</strong>, {longDate(s.date)} at {formatMinute(s.startMinute)}
                      {view.people.length > 1 ? ` · ${nameOf(b.memberId)}` : ""}
                      {b.status === "waitlist" ? " · On the waitlist" : ""}
                    </span>
                    {b.status === "booked" && s.pastCutoff ? (
                      <span className="hint">It's too close to class to cancel here. Please call {view.phone || "the front desk"}.</span>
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
          <h3>Coming up</h3>
          {data.sessions.length === 0 ? (
            <p className="muted">No classes in the next {data.daysAhead} days.</p>
          ) : (
            <ul className="plain-list stack" aria-label="Classes coming up">
              {data.sessions.map((s) => {
                const key = `${s.classId}|${s.date}`;
                const label = `${s.name} on ${longDate(s.date)} at ${formatMinute(s.startMinute)}`;
                const taken = who ? s.bookings.some((b) => b.memberId === who) : false;
                return (
                  <li key={key} className="stack" style={{ gap: "0.25rem" }}>
                    <span>
                      <strong>{s.name}</strong> · {longDate(s.date)} at {formatMinute(s.startMinute)} · {s.durationMinutes} min{s.instructor ? ` with ${s.instructor}` : ""}
                    </span>
                    <span className="hint">{s.spotsLeft > 0 ? `${s.spotsLeft} spot${s.spotsLeft === 1 ? "" : "s"} left` : `Full${s.waiting ? ` · ${s.waiting} waiting` : ""}`}</span>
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
        </>
      )}
    </section>
  );
}
