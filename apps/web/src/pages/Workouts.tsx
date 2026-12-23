import { useCallback, useEffect, useState } from "react";
import { checkinText } from "@sas/core";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { SlippingAway } from "../components/SlippingAway";
import { TeamFormChecks } from "../components/TeamFormChecks";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { dayIn, shortDate } from "../lib/dates";
import { fitness, type FitnessHome, type Hurt, type NewCheckin, type Slipping } from "../lib/workouts";

type Person = { id: string; name: string; lastDay: string | null; yours: boolean };

/** Workouts: what needs a look, people, and the exercise list with its QR signs. */
export function Workouts() {
  const { business } = useCurrentBusiness();
  const [home, setHome] = useState<FitnessHome | null>(null);
  const [hurts, setHurts] = useState<Hurt[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [checkins, setCheckins] = useState<NewCheckin[]>([]);
  const [slipping, setSlipping] = useState<Slipping[]>([]);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const id = business?.id;

  const load = useCallback(async () => {
    if (!id) return;
    const h = await fitness.home(id);
    if (h.on && h.canEdit) {
      const [a, b, c, s] = await Promise.all([fitness.hurts(id), fitness.people(id), fitness.newCheckins(id), fitness.slipping(id)]);
      setCheckins(c.checkins);
      setSlipping(s.people);
      setHurts(a.hurts);
      setPeople(b.people);
    }
    setHome(h);
  }, [id]);
  useEffect(() => {
    load().catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load workouts." }));
  }, [load]);

  if (!business) return null;
  async function run(work: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await work();
      await load();
      setMessage({ kind: "success", text });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }
  const day = (at: string) => shortDate(dayIn(at, business.timezone));
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const list = home?.exercises.filter((e) => words.every((w) => `${e.name} ${e.equipment}`.toLowerCase().includes(w))) ?? [];

  return (
    <div className="stack">
      <PageTitle>Workouts</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!home ? (
        !message && <p role="status">Loading…</p>
      ) : !home.on ? (
        <section className="card stack" aria-labelledby="start-title">
          <h2 id="start-title" style={{ margin: 0 }}>Workouts are off</h2>
          <p style={{ margin: 0 }}>
            Put a QR code on each machine. Members scan it to see how to use it, what they did last time and log their sets. They can report a machine broken, or say an exercise hurts and get a swap you approved.
          </p>
          {home.canManage ? (
            <button className="btn btn-block" type="button" disabled={busy} onClick={() => void run(async () => (await fitness.turnOn(business.id, true), "Workouts are on."))}>
              Turn on workouts
            </button>
          ) : (
            <p style={{ margin: 0 }}>The owner, an admin or a manager can turn it on.</p>
          )}
        </section>
      ) : (
        <>
          {home.canEdit && <TeamFormChecks businessId={business.id} />}
          {home.canEdit && home.videos && <p style={{ margin: 0 }}><Link to="/availability">Set aside time to answer videos</Link></p>}
          {hurts.length > 0 && (
            <section className="stack" aria-labelledby="hurts-title">
              <h2 id="hurts-title" style={{ margin: 0 }}>This hurts</h2>
              <ul className="visit-list">
                {hurts.map((h) => (
                  <li key={h.id} className="lines">
                    <span>
                      <strong>{h.clientId ? <Link to={`/workouts/people/${h.clientId}`}>{h.name}</Link> : h.name}</strong>: {h.where}, on {h.exercise} ({day(h.at)})
                    </span>
                    {h.note && <span>“{h.note}”</span>}
                    <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => void run(async () => (await fitness.hurtSeen(business.id, h.id), "Marked as handled."))}>
                      Mark handled<span className="visually-hidden"> {h.name}, {h.exercise}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {home.broken.length > 0 && (
            <section className="stack" aria-labelledby="broken-title">
              <h2 id="broken-title" style={{ margin: 0 }}>Broken machines</h2>
              <ul className="visit-list">
                {[...new Map(home.broken.map((b) => [b.exerciseId, b])).values()].map((b) => {
                  const reports = home.broken.filter((x) => x.exerciseId === b.exerciseId);
                  return (
                    <li key={b.exerciseId} className="lines">
                      <strong>{b.name}</strong>
                      {reports.map((r) => (
                        <span key={r.id}>{day(r.at)}{r.note ? `: “${r.note}”` : ""}</span>
                      ))}
                      <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => void run(async () => (await fitness.fixed(business.id, b.id), `${b.name} is marked fixed.`))}>
                        Mark fixed<span className="visually-hidden"> {b.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {checkins.length > 0 && (
            <section className="stack" aria-labelledby="checkins-title">
              <h2 id="checkins-title" style={{ margin: 0 }}>New check-ins</h2>
              <ul className="visit-list">
                {checkins.map((c) => (
                  <li key={c.id} className="lines">
                    <span><strong><Link to={`/workouts/people/${c.clientId}`}>{c.name}</Link></strong>, week of {shortDate(c.week)}</span>
                    <span>{checkinText(c.answers)}</span>
                    {c.answers.note && <span>“{c.answers.note}”</span>}
                    <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => void run(async () => (await fitness.checkinSeen(business.id, c.id), "Marked as read."))}>
                      Mark read<span className="visually-hidden"> {c.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {home.canEdit && <SlippingAway people={slipping} dayOf={(at) => dayIn(at, business.timezone)} send={async (p, text) => {
              await fitness.sendMessage(business.id, p.clientId, text);
              await load();
            }} />}
          {home.canEdit && (
            <section className="stack" aria-labelledby="people-title">
              <h2 id="people-title" style={{ margin: 0 }}>People</h2>
              {people.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>No one yet. People show here once they log a workout or have a trainer. Choose a trainer on the client's page.</p>
              ) : (
                <ul className="visit-list">
                  {people.map((p) => (
                    <li key={p.id} className="row" style={{ justifyContent: "space-between" }}>
                      <Link to={`/workouts/people/${p.id}`}>{p.name}</Link>
                      <span className="muted">
                        {p.lastDay ? `Last workout ${shortDate(p.lastDay)}` : "No workouts yet"}
                        {p.yours && home.canManage ? " · your client" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {home.canEdit && (
            <section className="stack" aria-labelledby="programs-title">
              <h2 id="programs-title" style={{ margin: 0 }}>Programs</h2>
              <p style={{ margin: 0 }}>Weekly plans you make once and give to clients, or offer to members.</p>
              <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to="/workouts/programs">Open programs</Link>
            </section>
          )}
          <section className="stack" aria-labelledby="list-title">
            <h2 id="list-title" style={{ margin: 0 }}>Exercises and machines</h2>
            <div className="row">
              {home.canEdit && <Link className="btn" to="/workouts/exercises/new">Add an exercise</Link>}
              {home.exercises.length > 0 && <Link className="btn btn-secondary" to="/workouts/signs">Print QR signs</Link>}
              {home.link && <a className="btn btn-secondary" href={new URL(home.link, window.location.origin).pathname} target="_blank" rel="noreferrer">See the members' page<span className="visually-hidden"> (opens a new tab)</span></a>}
            </div>
            {home.canEdit && home.exercises.length === 0 && (
              <button className="btn btn-block" type="button" disabled={busy} onClick={() => void run(async () => `${(await fitness.addStarter(business.id)).added} exercises added. Change or remove any of them.`)}>
                Add the app's exercise list
              </button>
            )}
            {home.exercises.length > 0 && (
              <>
                <div className="field">
                  <label htmlFor="find-exercise">Find an exercise</label>
                  <input id="find-exercise" type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <p role="status" className="hint" style={{ margin: 0 }}>{words.length ? `${list.length} ${list.length === 1 ? "match" : "matches"}.` : ""}</p>
                <ul className="visit-list">
                  {list.map((e) => (
                    <li key={e.id} className="row" style={{ justifyContent: "space-between" }}>
                      {home.canEdit ? <Link to={`/workouts/exercises/${e.id}`}>{e.name}</Link> : <span>{e.name}</span>}
                      <span className="muted">{e.equipment}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          {home.canManage && (
            <section className="stack" aria-labelledby="off-title">
              <h2 id="off-title" style={{ margin: 0 }}>Turn off</h2>
              <p className="hint" style={{ margin: 0 }}>The QR codes stop working until it's on again. Nothing is deleted.</p>
              <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => void run(async () => (await fitness.turnOn(business.id, false), "Workouts are off."))}>
                Turn off workouts
              </button>
            </section>
          )}
        </>
      )}
    </div>
  );
}
