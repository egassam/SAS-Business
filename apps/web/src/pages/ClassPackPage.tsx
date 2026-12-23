import { useEffect, useRef, useState } from "react";
import { formatMinute, ownEmailNote } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { PoweredBy } from "../components/SasLogo";
import { ApiError } from "../lib/api";
import { STATUS_LABEL, packPage, type PackPage } from "../lib/classes";
import { longDate } from "../lib/dates";

const classesWord = (n: number) => `${n} class${n === 1 ? "" : "es"}`;

/**
 * A class pack's own page (owner, 2026-12-17), from the private link in the purchase email (the key is after "#"):
 * classes left, booking any class from the pack (no card needed), and cancelling before the cutoff.
 */
export function ClassPackPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [v, setV] = useState<PackPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [full, setFull] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLDivElement>(null);

  const load = () => {
    if (!token) return setError("This link is not complete. Open it again from your email.");
    packPage
      .view(token)
      .then((r) => {
        setV(r);
        document.title = `Your class pack at ${r.business}`;
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't open your class pack."));
  };
  useEffect(() => {
    document.title = "Your class pack";
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  useEffect(() => {
    if (note || error) noteRef.current?.focus();
  }, [note, error]);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      setNote(await fn());
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function book(s: PackPage["sessions"][number], waitlist: boolean) {
    const key = `${s.classId}:${s.date}`;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await packPage.book(token, { classId: s.classId, date: s.date, waitlist });
      setFull(null);
      setNote(
        r.status === "waitlist"
          ? `You're on the waitlist for ${s.name}, ${longDate(s.date)}. If a spot opens, it's yours and we'll email you. ${classesWord(r.left)} left.`
          : `You're booked for ${s.name}, ${longDate(s.date)} at ${formatMinute(s.startMinute)}. ${classesWord(r.left)} left.`,
      );
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === "full") setFull(key);
      else setError(e instanceof ApiError ? e.message : "Couldn't book it. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const upcoming = v?.bookings.filter((b) => b.upcoming && ["booked", "waitlist"].includes(b.status)) ?? [];
  const past = v?.bookings.filter((b) => !upcoming.includes(b)) ?? [];
  const days = v ? [...new Set(v.sessions.map((s) => s.date))] : [];

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={v?.palette ?? null} />
      <h1>{v ? `Your class pack at ${v.business}` : "Your class pack"}</h1>
      <div ref={noteRef} tabIndex={-1}>
        {error && <Alert kind="error">{error}</Alert>}
        {note && <Alert kind="success">{note}</Alert>}
      </div>
      {!v ? (
        !error && <p role="status">Loading…</p>
      ) : (
        <>
          <section className="card stack" aria-labelledby="cpp-pack" style={{ gap: "0.25rem" }}>
            <h2 id="cpp-pack">{v.name}</h2>
            {v.status === "active" ? (
              <p>
                <strong>{classesWord(v.left)} left</strong> of {v.classes}
                {v.expiresOn ? `, to use by ${longDate(v.expiresOn)}` : ""}.
              </p>
            ) : (
              <p>
                <strong>This pack is closed.</strong>
                {v.refundedClasses ? ` ${classesWord(v.refundedClasses)} refunded.` : ""}
                {v.keptClasses ? ` It expired with ${classesWord(v.keptClasses)} unused.` : ""}
              </p>
            )}
            <p className="hint">
              This page is just for you: anyone with the link can book with your pack. A late cancel or no-show uses a class.
              {v.cancelHours > 0 ? ` You can cancel here until ${v.cancelHours} hour${v.cancelHours === 1 ? "" : "s"} before class.` : ""}
            </p>
            {v.classesPath && (
              <p>
                <a href={v.classesPath}>{v.status === "active" ? "Buy another pack" : "Buy a new pack"}</a>
              </p>
            )}
          </section>

          {upcoming.length > 0 && (
            <section className="stack" aria-labelledby="cpp-mine">
              <h2 id="cpp-mine">Your upcoming classes</h2>
              <ul className="visit-list" aria-label="Your upcoming classes">
                {upcoming.map((b) => (
                  <li key={b.id} className="card stack" style={{ gap: "0.25rem", overflowWrap: "anywhere" }}>
                    <span>
                      <strong>{b.className}</strong>, {longDate(b.date)} at {formatMinute(b.startMinute)} · {STATUS_LABEL[b.status as keyof typeof STATUS_LABEL] ?? b.status}
                    </span>
                    {b.canCancel ? (
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() => run(async () => {
                            const r = await packPage.cancel(token, b.id);
                            return `Cancelled. The class is back in your pack: ${classesWord(r.left)} left. ${ownEmailNote(r.email)}`;
                          })}
                        >
                          {b.status === "waitlist" ? "Leave the waitlist" : "Cancel"}
                          <span className="visually-hidden">
                            {" "}
                            {b.className}, {longDate(b.date)}
                          </span>
                        </button>
                      </div>
                    ) : (
                      <span className="hint">Too close to class to cancel here.{v.phone ? ` Please call ${v.phone}.` : ""}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {v.status === "active" && (
            <section className="stack" aria-labelledby="cpp-book">
              <h2 id="cpp-book">Book a class</h2>
              {v.left === 0 ? (
                <p className="muted">There are no classes left in your pack.</p>
              ) : days.length === 0 ? (
                <p className="muted">No classes to book right now.</p>
              ) : (
                days.map((d) => (
                  <section key={d} className="stack" aria-labelledby={`cpp-${d}`}>
                    <h3 id={`cpp-${d}`}>{longDate(d)}</h3>
                    <ul className="visit-list" aria-label={`Classes on ${longDate(d)}`}>
                      {v.sessions
                        .filter((s) => s.date === d)
                        .map((s) => {
                          const key = `${s.classId}:${s.date}`;
                          return (
                            <li key={key} className="card stack" style={{ gap: "0.25rem", overflowWrap: "anywhere" }}>
                              <span>
                                <strong>{s.name}</strong> · {formatMinute(s.startMinute)} · {s.durationMinutes} min{s.instructor ? ` · ${s.instructor}` : ""}
                              </span>
                              <span className="hint">{s.booked ? "You're booked" : s.spotsLeft > 0 ? `${s.spotsLeft} spot${s.spotsLeft === 1 ? "" : "s"} left` : "Full: waitlist open"}</span>
                              {!s.booked && (
                                <div className="row">
                                  {full === key || s.spotsLeft === 0 ? (
                                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => book(s, true)}>
                                      Join the waitlist
                                      <span className="visually-hidden">
                                        {" "}
                                        for {s.name}, {longDate(s.date)}
                                      </span>
                                    </button>
                                  ) : (
                                    <button type="button" className="btn" disabled={busy} onClick={() => book(s, false)}>
                                      Book
                                      <span className="visually-hidden">
                                        {" "}
                                        {s.name}, {longDate(s.date)} at {formatMinute(s.startMinute)}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </li>
                          );
                        })}
                    </ul>
                  </section>
                ))
              )}
            </section>
          )}

          {past.length > 0 && (
            <details>
              <summary>Past and cancelled ({past.length})</summary>
              <ul className="plain-list">
                {past.map((b) => (
                  <li key={b.id}>
                    {b.className}, {longDate(b.date)}: {STATUS_LABEL[b.status as keyof typeof STATUS_LABEL] ?? b.status}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <PoweredBy />
    </main>
  );
}
