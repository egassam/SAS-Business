import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { formatCents, formatMinute, visitEmailNote } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { STATUS_LABEL, classes, type ClassSettings, type ClassSession, type Roster, type RosterPerson } from "../lib/classes";
import { longDate, minuteToTime, timeToMinute } from "../lib/dates";
import { scheduling, type Client } from "../lib/scheduling";

type Message = { kind: "success" | "error"; text: string } | null;

/**
 * One class date (owner, 2026-12-11): who is booked and waiting, checking people in, no-shows, cancels and
 * late cancels, adding someone (members by their plan's rules, others as drop-ins who pay at the desk), and
 * for the owner: a substitute, another room or time for this date, or cancelling it.
 */
export function ClassRoster() {
  const { classId = "", date = "" } = useParams();
  const { business } = useCurrentBusiness();
  const [r, setR] = useState<Roster | null>(null);
  const [s, setS] = useState<ClassSettings | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const [addId, setAddId] = useState("");
  const [askWaitlist, setAskWaitlist] = useState(false);
  const [askOverride, setAskOverride] = useState<string | null>(null);
  const [change, setChange] = useState<{ instructorUserId: string; roomId: string; time: string } | null>(null);
  const [emailClient, setEmailClient] = useState(true);
  const [moving, setMoving] = useState<RosterPerson | null>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const owner = business?.permissions.includes("business:manage") ?? false;

  const load = () => {
    if (!business) return;
    classes
      .roster(business.id, classId, date)
      .then(setR)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the class." }));
  };
  useEffect(load, [business, classId, date]);
  useEffect(() => {
    if (!business) return;
    classes.settings(business.id).then(setS).catch(() => {});
    scheduling.clients(business.id).then((x) => setClients(x.clients)).catch(() => setClients([]));
  }, [business]);
  useEffect(() => {
    if (message) messageRef.current?.focus();
  }, [message]);

  if (!business) return null;
  if (!r) return message ? <Alert kind="error">{message.text}</Alert> : <p role="status">Loading…</p>;

  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ kind: "success", text });
      load();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const act = (p: RosterPerson, action: Parameters<typeof classes.act>[2], waive = false) =>
    run(async () => {
      const res = await classes.act(business!.id, p.id, action, waive, emailClient);
      const spot = `${res.gaveSpot ? " The spot went to the next person on the waitlist, who was emailed." : ""}${res.email ? ` ${visitEmailNote(res.email)}` : ""}`;
      if (action === "attended") return `${p.name} is checked in.`;
      if (action === "no-show") return `${p.name} is marked as a no-show.${res.rule === "fee" ? " The fee was added." : p.fromPack ? (waive ? " The class went back to their pack." : " It used a class from their pack.") : ""}`;
      if (action === "late-cancel" && p.fromPack) return `${p.name}'s booking is a late cancel.${waive ? " The class went back to their pack." : " It used a class from their pack."}${spot}`;
      if (action === "late-cancel") return `${p.name}'s booking is a late cancel.${res.rule === "fee" ? " The fee was added to their membership." : res.rule === "visit" ? " It used one of their visits." : ""}${spot}`;
      if (action === "cancel") return `${p.name}'s booking is cancelled.${p.pay === "card" ? " Their card payment is refunded." : ""}${spot}`;
      if (action === "refund") return `${p.name}'s card payment is refunded.`;
      return `Undone for ${p.name}.`;
    });

  async function add(waitlist: boolean, override: boolean) {
    if (!addId) return setMessage({ kind: "error", text: "Choose who to add." });
    setBusy(true);
    setMessage(null);
    try {
      const res = await classes.book(business!.id, classId, date, { clientId: addId, waitlist, override, emailClient });
      const name = clients.find((c) => c.id === addId)?.name ?? "They";
      setMessage({
        kind: "success",
        text:
          res.status === "waitlist"
            ? `${name} is on the waitlist${res.kind === "pack" ? " (from their class pack)" : ""}.`
            : `${name} is booked${res.kind === "pack" ? " from their class pack" : res.kind === "dropin" && r!.dropinCents > 0 ? `, as a drop-in who pays ${formatCents(r!.dropinCents)} at the desk` : ""}.${res.email ? ` ${visitEmailNote(res.email)}` : ""}`,
      });
      setAddId("");
      setAskWaitlist(false);
      setAskOverride(null);
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === "full") setAskWaitlist(true);
      else if (e instanceof ApiError && e.code === "not_allowed") setAskOverride(e.message);
      else setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not add them." });
    } finally {
      setBusy(false);
    }
  }

  const active = r.people.filter((p) => ["booked", "attended", "paying", "no_show"].includes(p.status));
  const waiting = r.people.filter((p) => p.status === "waitlist");
  const other = r.people.filter((p) => !active.includes(p) && !waiting.includes(p));
  const still = r.people.some((p) => p.status === "booked");
  const lateWord = r.lateAction === "fee" ? ` (${formatCents(r.lateFeeCents)} fee)` : r.lateAction === "visit" ? " (uses a visit)" : "";
  const title = `${r.name}, ${longDate(r.date)}`;

  return (
    <div className="stack">
      <p>
        <Link to="/classes">
          <span aria-hidden="true">‹ </span>Group classes
        </Link>
      </p>
      <PageTitle>{title}</PageTitle>
      <div ref={messageRef} tabIndex={-1}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>
      <section className="card stack" aria-label="About this class" style={{ gap: "0.25rem" }}>
        <span>
          <strong>{formatMinute(r.startMinute)}</strong> · {r.durationMinutes} min · {r.instructor}
          {r.room ? ` · ${r.room}` : ""}
        </span>
        <span className={r.cancelled ? "error-text" : undefined}>{r.cancelled ? "This date is cancelled." : `${r.booked} of ${r.capacity} booked${waiting.length ? ` · ${waiting.length} waiting` : ""}`}</span>
        {r.description && <span className="hint">{r.description}</span>}
      </section>

      {!r.cancelled && !r.started && (
        <label className="choice">
          <input type="checkbox" checked={emailClient} onChange={(e) => setEmailClient(e.target.checked)} />
          <span>
            Email the client
            <span className="hint">When you book, move or cancel someone here. We say each time whether the email went.</span>
          </span>
        </label>
      )}

      {moving && (
        <MovePanel
          key={moving.id}
          p={moving}
          r={r}
          businessId={business.id}
          emailClient={emailClient}
          onClose={() => setMoving(null)}
          onMoved={(text) => {
            setMoving(null);
            setMessage({ kind: "success", text });
            load();
          }}
        />
      )}

      <section className="stack" aria-labelledby="cr-booked">
        <h2 id="cr-booked">Booked ({active.length})</h2>
        {active.length === 0 ? (
          <p className="muted">Nobody yet.</p>
        ) : (
          <ul className="visit-list" aria-label="Booked">
            {active.map((p) => (
              <Person key={p.id} p={p} r={r} busy={busy} lateWord={lateWord} act={act} move={setMoving} />
            ))}
          </ul>
        )}
        {r.started && still && !r.cancelled && (
          <div className="row">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => run(async () => `${(await classes.noShows(business!.id, classId, date)).count} marked as no-shows.`)}
            >
              Mark everyone not checked in as a no-show
            </button>
          </div>
        )}
      </section>

      {waiting.length > 0 && (
        <section className="stack" aria-labelledby="cr-wait">
          <h2 id="cr-wait">Waitlist ({waiting.length})</h2>
          <p className="hint">When a spot opens, the first person gets it and is emailed.</p>
          <ol className="visit-list" aria-label="Waitlist">
            {waiting.map((p) => (
              <Person key={p.id} p={p} r={r} busy={busy} lateWord={lateWord} act={act} move={setMoving} />
            ))}
          </ol>
        </section>
      )}

      {!r.cancelled && !r.started && (
        <section className="card stack" aria-labelledby="cr-add">
          <h2 id="cr-add">Add someone</h2>
          <div className="field">
            <label htmlFor="cr-client">Client</label>
            <select
              id="cr-client"
              value={addId}
              onChange={(e) => {
                setAddId(e.target.value);
                setAskWaitlist(false);
                setAskOverride(null);
              }}
            >
              <option value="">Choose a client</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <span className="hint">Members whose plan includes classes are booked as members; then anyone with a class pack, from their pack; anyone else as a drop-in who pays at the desk.</span>
          </div>
          {askWaitlist && <Alert kind="info">The class is full. Add them to the waitlist?</Alert>}
          {askOverride && <Alert kind="info">{askOverride} Book them anyway?</Alert>}
          <div className="row">
            {askWaitlist ? (
              <button type="button" className="btn" disabled={busy} onClick={() => add(true, !!askOverride)}>
                Add to the waitlist
              </button>
            ) : askOverride ? (
              <button type="button" className="btn" disabled={busy} onClick={() => add(false, true)}>
                Book anyway
              </button>
            ) : (
              <button type="button" className="btn" disabled={busy || !addId} onClick={() => add(false, false)}>
                Book
              </button>
            )}
          </div>
        </section>
      )}

      {other.length > 0 && (
        <details>
          <summary>Cancelled ({other.length})</summary>
          <ul className="visit-list" aria-label="Cancelled">
            {other.map((p) => (
              <Person key={p.id} p={p} r={r} busy={busy} lateWord={lateWord} act={act} move={setMoving} />
            ))}
          </ul>
        </details>
      )}

      {owner && s && (
        <section className="card stack" aria-labelledby="cr-date">
          <h2 id="cr-date">This date only</h2>
          {r.cancelled ? (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(async () => (await classes.restoreDate(business!.id, classId, date), "The class is back on for this date. Nobody was re-booked."))}>
              Bring this date back
            </button>
          ) : r.started ? (
            <p className="hint">This class has started.</p>
          ) : change ? (
            <div className="stack">
              <div className="field">
                <label htmlFor="cr-instructor">Instructor</label>
                <select id="cr-instructor" value={change.instructorUserId} onChange={(e) => setChange({ ...change, instructorUserId: e.target.value })}>
                  {s.instructors.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cr-room">Room</label>
                <select id="cr-room" value={change.roomId} onChange={(e) => setChange({ ...change, roomId: e.target.value })}>
                  <option value="">No room</option>
                  {s.rooms.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </div>
              <Field label="Start time" type="time" value={change.time} onChange={(e) => setChange({ ...change, time: e.target.value })} />
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const m = timeToMinute(change.time);
                      if (m === null) throw new ApiError(400, "invalid_input", "Choose the start time.");
                      await classes.changeDate(business!.id, classId, date, { instructorUserId: change.instructorUserId, roomId: change.roomId || null, startMinute: m });
                      setChange(null);
                      return "Saved for this date.";
                    })
                  }
                >
                  Save for this date
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setChange(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={() => setChange({ instructorUserId: r.instructorUserId, roomId: r.roomId ?? "", time: minuteToTime(r.startMinute) })}>
                Substitute, room or time
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Cancel ${r.name} on ${longDate(r.date)}? Everyone booked or waiting is emailed, and drop-ins who paid by card are refunded.`)) return;
                  run(async () => {
                    const res = await classes.cancelDate(business!.id, classId, date);
                    return `Cancelled. ${res.told} ${res.told === 1 ? "person was" : "people were"} told.${res.refundFailed ? ` ${res.refundFailed} card refund${res.refundFailed === 1 ? "" : "s"} didn't go through: use Refund again below.` : ""}`;
                  });
                }}
              >
                Cancel this date
              </button>
            </div>
          )}
        </section>
      )}
      {!owner && <p className="hint">The owner can change or cancel this date.</p>}
    </div>
  );
}

/** Pick another class with room for someone booked or waiting (2026-12-22). Their payment or pack class goes with them. */
function MovePanel({ p, r, businessId, emailClient, onClose, onMoved }: { p: RosterPerson; r: Roster; businessId: string; emailClient: boolean; onClose: () => void; onMoved: (text: string) => void }) {
  const [list, setList] = useState<ClassSession[] | null>(null);
  const [pick, setPick] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
    // The next four weeks, from today.
    classes
      .schedule(businessId, "", 28)
      .then((x) => setList(x.sessions.filter((c) => !c.cancelled && !c.started && !(c.classId === r.classId && c.date === r.date))))
      .catch(() => setError("Could not load the classes. Close this and try again."));
  }, [businessId, r.classId, r.date]);
  const key = (c: ClassSession) => `${c.classId}|${c.date}`;
  const open = list?.filter((c) => c.booked < c.capacity) ?? [];
  const chosen = open.find((c) => key(c) === pick);

  async function go(override: boolean) {
    if (!chosen) return setError("Choose the class to move to.");
    setBusy(true);
    setError(null);
    try {
      const res = await classes.move(businessId, p.id, { classId: chosen.classId, date: chosen.date, override, emailClient });
      onMoved(
        `${p.name} is moved to ${chosen.name}, ${longDate(chosen.date)} at ${formatMinute(chosen.startMinute)}.` +
          (res.keptPrice ? " Their card payment stays as it was: that class has a different price, and nothing more was charged or refunded." : "") +
          (res.gaveSpot ? " The spot went to the next person on the waitlist, who was emailed." : "") +
          ` ${visitEmailNote(res.email)}`,
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === "not_allowed") setAsk(e.message);
      else setError(e instanceof ApiError ? e.message : "Could not move them. Try again.");
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="cr-move">
      <h2 id="cr-move" ref={heading} tabIndex={-1}>
        Move {p.name}
      </h2>
      {error && <Alert kind="error">{error}</Alert>}
      {!list ? (
        !error && <p role="status">Loading…</p>
      ) : open.length === 0 ? (
        <p>No other class in the next 4 weeks has room.</p>
      ) : (
        <div className="field">
          <label htmlFor="cr-move-to">Move to</label>
          <select
            id="cr-move-to"
            value={pick}
            onChange={(e) => {
              setPick(e.target.value);
              setAsk(null);
              setError(null);
            }}
          >
            <option value="">Choose a class</option>
            {open.map((c) => (
              <option key={key(c)} value={key(c)}>
                {longDate(c.date)}, {formatMinute(c.startMinute)}: {c.name} ({c.capacity - c.booked} left)
              </option>
            ))}
          </select>
          <span className="hint">Classes with room in the next 4 weeks. What they paid, or their pack class, goes with them. Their spot here goes to the waitlist.</span>
        </div>
      )}
      {ask && <Alert kind="info">{ask} Move them anyway?</Alert>}
      <div className="row">
        {open.length > 0 && (
          <button type="button" className="btn" disabled={busy || !pick} onClick={() => go(!!ask)}>
            {ask ? "Move anyway" : "Move"}
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Keep them here
        </button>
      </div>
    </section>
  );
}

function Person({ p, r, busy, lateWord, act, move }: { p: RosterPerson; r: Roster; busy: boolean; lateWord: string; act: (p: RosterPerson, a: Parameters<typeof classes.act>[2], waive?: boolean) => void; move: (p: RosterPerson) => void }) {
  const who = <span className="visually-hidden"> {p.name}</span>;
  const extra = [
    p.fromPack ? `Class pack${p.packWaived ? ", class given back" : ""}` : p.kind === "dropin" ? (p.priceCents > 0 ? (p.pay === "card" ? `Drop-in, paid by card${p.refunded ? ", refunded" : ""}` : `Drop-in, pays ${formatCents(p.priceCents)} at the desk`) : "Drop-in") : "Member",
    p.feeCharged ? "fee added" : null,
    p.visitUsed && p.status !== "attended" ? "visit used" : null,
  ].filter(Boolean);
  return (
    <li className="card stack" style={{ gap: "0.25rem", minWidth: 0, overflowWrap: "anywhere" }}>
      <span>
        <strong>{p.clientId ? <Link to={`/clients/${p.clientId}`}>{p.name}</Link> : p.name}</strong> · {STATUS_LABEL[p.status]}
      </span>
      <span className="hint">{extra.join(" · ")}</span>
      {!r.cancelled && (
        <div className="row">
          {p.status === "booked" && (
            <button type="button" className="btn" disabled={busy} onClick={() => act(p, "attended")}>
              Check in{who}
            </button>
          )}
          {p.status === "booked" && r.started && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "no-show")}>
              No-show{p.fromPack ? " (uses a class)" : ""}
              {who}
            </button>
          )}
          {p.status === "booked" && r.started && p.fromPack && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "no-show", true)}>
              No-show, give the class back{who}
            </button>
          )}
          {(p.status === "booked" || p.status === "waitlist") && !r.started && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => move(p)}>
              Move{who}
            </button>
          )}
          {(p.status === "booked" || p.status === "waitlist") && !r.started && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "cancel")}>
              Cancel{who}
            </button>
          )}
          {p.status === "booked" && !r.started && p.fromPack && (
            <>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "late-cancel")}>
                Late cancel (uses a class){who}
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "late-cancel", true)}>
                Late cancel, give the class back{who}
              </button>
            </>
          )}
          {p.status === "booked" && !r.started && p.kind === "member" && r.lateAction !== "none" && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "late-cancel")}>
              Late cancel{lateWord}
              {who}
            </button>
          )}
          {["attended", "no_show", "late_cancel"].includes(p.status) && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "undo")}>
              Undo{who}
            </button>
          )}
        </div>
      )}
      {p.refundDue && (
        <div className="row">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(p, "refund")}>
            Refund the card payment{who}
          </button>
        </div>
      )}
    </li>
  );
}
