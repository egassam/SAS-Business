import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { HURTS_ADVICE, beats, setText, swapsFor, type ProgramItem, type SetEntry } from "@sas/core";
import { Alert } from "../components/Alert";
import { SpotPicker } from "../components/BodyMap";
import { BrandTheme } from "../components/BrandTheme";
import { EmailCodeSignIn } from "../components/EmailCodeSignIn";
import { PoweredBy } from "../components/SasLogo";
import { ProgramToday, todaysDay } from "../components/ProgramToday";
import { MyFormChecks } from "../components/MyFormChecks";
import { MyTeam } from "../components/MyTeam";
import { ProgressView } from "../components/ProgressView";
import { VideoPlayer } from "../components/VideoPlayer";
import { SetForm } from "../components/SetForm";
import { WorkoutDays } from "../components/WorkoutDays";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import {
  addWaiting, dropWaiting, firstPerson, forgetPhone, noSignal, openWithoutSignal, forgetPlans, rememberPage, rememberPlan, rememberedPage, rememberedPlan, sendWaiting, waiting, workouts,
  type ExerciseLog, type GymPage, type LoggedSet, type PlanInfo, type PublicExercise, type Waiting, type WaitingSet, type WorkoutPerson,
} from "../lib/workouts";

const say = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);
const NO_SIGNAL = "There's no signal right now. Please try again in a moment.";
type Problem = "none" | "no_signal" | "signed_out" | "look_only" | "other";

/**
 * What a machine's QR code opens (owner, 2026-12-22; docs/FITNESS_PLAN.md). Anyone: how to use it, and report it broken.
 * Signed in once with an emailed code: last time, log sets, and "This hurts". Works with no signal: sets wait on the phone.
 */
export function WorkoutPage({ progress = false, videos = false }: { progress?: boolean; videos?: boolean }) {
  const { gym = "", code } = useParams();
  const [page, setPage] = useState<GymPage | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [personId, setPersonId] = useState<string | null>(firstPerson.get);
  const [queue, setQueue] = useState<Waiting[]>(() => waiting(gym));
  const [problem, setProblem] = useState<Problem>("none");
  const [notice, setNotice] = useState<string | null>(null);
  /** Goes up when sets reached the server, so what's shown is read again. */
  const [saved, setSaved] = useState(0);

  /** Signed in from the client portal: what's on the screen stays when the signal drops, because the phone keeps nothing. */
  const fromPortal = useRef<GymPage | null>(null);
  const load = useCallback(async () => {
    try {
      const p = await workouts.page(gym);
      rememberPage(gym, p);
      if (!p.people.length || p.withPortal) forgetPlans(gym);
      if (fromPortal.current && !p.people.length) setNotice("You were signed out with your client portal, after 30 minutes without activity. Sign in below, or open workouts from the portal again.");
      fromPortal.current = p.withPortal ? p : null;
      setPage(p);
      setOffline(false);
      setError(null);
    } catch (err) {
      const kept = noSignal(err) ? (fromPortal.current ?? rememberedPage(gym)) : null;
      if (kept) {
        setPage(kept);
        setOffline(true);
      } else setError(say(err, "There's no signal, and this page hasn't been opened on this phone before. Try again when you have signal."));
    }
  }, [gym]);
  useEffect(() => {
    openWithoutSignal();
    void load();
  }, [load]);

  const people = page?.people ?? [];
  const ids = people.map((p) => p.id).join(",");
  const person = people.find((p) => p.id === personId) ?? people[0] ?? null;
  const mine = queue.filter((x) => people.some((p) => p.id === x.personId));

  // Sent, but not in a list read since: still shown, so a set never seems to vanish when the signal drops right after.
  const [justSent, setJustSent] = useState<WaitingSet[]>([]);
  const settled = useCallback((gone: string[]) => setJustSent((x) => x.filter((s) => !gone.includes(s.id))), []);

  const send = useCallback(async () => {
    const list = ids ? ids.split(",") : [];
    if (!waiting(gym).some((x) => list.includes(x.personId))) return;
    const r = await sendWaiting(gym, list);
    setQueue(waiting(gym));
    setJustSent((x) => [...x, ...r.sets]);
    setProblem(r.problem);
    if (r.problem !== "no_signal") setOffline(false);
    if (r.refused.length) setNotice(`${r.refused.length === 1 ? "One entry" : `${r.refused.length} entries`} couldn't be saved: ${[...new Set(r.refused)].join(" ")}`);
    if (r.sent) setSaved((n) => n + 1);
    if (r.problem === "signed_out") void load();
  }, [gym, ids, load]);

  // Sent as soon as there's signal: now, when the phone says it's back, and every 20 seconds while something waits.
  useEffect(() => {
    void send();
    const back = () => {
      void load();
      void send();
    };
    window.addEventListener("online", back);
    const timer = setInterval(() => void send(), 20_000);
    return () => {
      window.removeEventListener("online", back);
      clearInterval(timer);
    };
  }, [send, load]);

  // Their program and recent sets, for what's next. The program is kept on the phone for when there's no signal.
  const who = person?.id;
  const keepPlan = !page?.withPortal;
  const [mineInfo, setMineInfo] = useState<{ plan: PlanInfo; sets: LoggedSet[] | null; error: string | null } | null>(null);
  const [planRound, setPlanRound] = useState(0);
  useEffect(() => {
    if (!who) return setMineInfo(null);
    let on = true;
    void Promise.allSettled([workouts.plan(gym, who), workouts.history(gym, who)]).then(([p, h]) => {
      if (!on) return;
      if (p.status === "fulfilled" && keepPlan) rememberPlan(gym, who, p.value.plan);
      setMineInfo({
        plan: p.status === "fulfilled" ? p.value : { plan: rememberedPlan(gym, who), choices: [] },
        sets: h.status === "fulfilled" ? h.value.sets : null,
        error: h.status === "fulfilled" ? null : say(h.reason, "Your past workouts show when there's signal."),
      });
    });
    return () => {
      on = false;
    };
  }, [gym, who, saved, planRound, keepPlan]);

  const add = (item: Waiting) => {
    addWaiting(gym, item);
    setQueue(waiting(gym));
    void send();
  };

  const exercise = code ? page?.exercises.find((e) => e.code === code) : undefined;
  const title = progress ? "Your progress" : videos ? "Form checks" : (exercise?.name ?? "Workouts");
  useEffect(() => {
    if (page) document.title = `${title}: ${page.business}`;
  }, [page, title]);

  if (!page) return <main className="booking" id="main">{error ? <Alert kind="error">{error}</Alert> : <p role="status">Loading…</p>}</main>;

  async function signOut() {
    if (mine.length && !window.confirm(`${mine.length === 1 ? "One entry hasn't" : `${mine.length} entries haven't`} been sent yet. Signing out deletes ${mine.length === 1 ? "it" : "them"}. Sign out anyway?`)) return;
    try {
      await workouts.logout(gym);
    } catch (err) {
      return setNotice(say(err, NO_SIGNAL));
    }
    forgetPhone(gym);
    fromPortal.current = null;
    setQueue([]);
    setNotice("You're signed out on this phone.");
    await load();
  }

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={page.palette} />
      <header className="booking-head">
        <p className="muted" style={{ margin: 0 }}>{page.business}</p>
        <h1>{title}</h1>
        {exercise?.equipment && <p className="muted">{exercise.equipment}</p>}
      </header>
      {(code || progress || videos) && (
        <p style={{ margin: 0 }}>
          <Link to={`/workout/${gym}`}>{progress || videos ? "Back to workouts" : "All exercises"}</Link>
        </p>
      )}
      {page.portalPath && (
        <p style={{ margin: 0 }}>
          <a href={page.portalPath}>Back to your client portal</a>
        </p>
      )}
      {notice && <Alert kind="info">{notice}</Alert>}
      <div role="status">
        {mine.length > 0 ? (
          <p className="alert alert-info">
            {mine.length === 1 ? "One entry is" : `${mine.length} entries are`} saved on this phone
            {problem === "look_only" ? ", but can't be added because your membership isn't active. Ask at the front desk." : " and will be sent when there's signal."}
          </p>
        ) : offline ? (
          <p className="alert alert-info">No signal. You can still log sets: they're kept on this phone and sent later.</p>
        ) : null}
      </div>
      {problem === "look_only" && mine.length > 0 && (
        <button
          className="btn btn-secondary"
          type="button"
          onClick={() => {
            dropWaiting(gym, mine.map((x) => x.id));
            setQueue(waiting(gym));
          }}
        >
          Delete them from this phone
        </button>
      )}
      {people.length > 1 && (
        <div className="field">
          <label htmlFor="workout-person">Whose workout is this?</label>
          <select id="workout-person" value={person?.id} onChange={(e) => setPersonId(e.target.value)}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {code && !exercise && <Alert kind="error">This exercise isn't in the list any more. Choose another one.</Alert>}
      {videos ? (
        person && <MyFormChecks key={person.id} gym={gym} personId={person.id} exercises={page.exercises} />
      ) : progress ? (
        person && <ProgressView key={person.id} at={workouts.progress(gym, person.id)} exercises={page.exercises} mine businessName={page.business} reload={saved} />
      ) : exercise ? (
        <ExerciseView key={`${exercise.id}:${person?.id ?? ""}`} gym={gym} page={page} e={exercise} person={person} info={mineInfo} queue={mine} justSent={justSent} settled={settled} saved={saved} add={add} setQueue={() => setQueue(waiting(gym))} onRemoved={() => setPlanRound((n) => n + 1)} />
      ) : (
        <GymHome gym={gym} page={page} person={person} info={mineInfo} queue={mine} onPlan={() => setPlanRound((n) => n + 1)} />
      )}
      {!person && (
        <section className="card stack" aria-labelledby="workout-signin-title">
          <h2 id="workout-signin-title" style={{ margin: 0 }}>Log your sets</h2>
          <p style={{ margin: 0 }}>Sign this phone in once to see what you did last time and keep track of your sets. For members and trainers' clients.</p>
          <EmailCodeSignIn
            business={page.business}
            sendCode={(email) => workouts.code(gym, email)}
            signIn={async (email, c) => {
              await workouts.login(gym, email, c);
              setNotice(null);
              await load();
            }}
          />
        </section>
      )}
      {person && (
        <section className="stack" aria-label="This phone">
          <p className="hint" style={{ margin: 0 }}>Signed in as {people.map((p) => p.name).join(" and ")}. {page.withPortal ? "You're signed in from your client portal, and signing out ends both." : "Sign out if this isn't your phone."}</p>
          <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" onClick={() => void signOut()}>
            Sign out
          </button>
        </section>
      )}
      <PoweredBy />
    </main>
  );
}

type Mine = { plan: PlanInfo; sets: LoggedSet[] | null; error: string | null } | null;
const waitingIds = (queue: Waiting[], person?: string) => queue.filter((x): x is Extract<Waiting, { kind: "set" }> => x.kind === "set" && x.personId === person).map((x) => x.exerciseId);

function GymHome({ gym, page, person, info, queue, onPlan }: { gym: string; page: GymPage; person: WorkoutPerson | null; info: Mine; queue: Waiting[]; onPlan: () => void }) {
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const sets = info?.sets ?? null;
  async function choose(programId: string | null) {
    try {
      await workouts.choosePlan(gym, person!.id, programId);
      setPlanError(null);
      setChoosing(false);
      onPlan();
    } catch (err) {
      setPlanError(say(err, NO_SIGNAL));
    }
  }
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const list = page.exercises.filter((e) => words.every((x) => `${e.name} ${e.equipment}`.toLowerCase().includes(x)));
  const days = new Set((sets ?? []).map((s) => s.day));
  const recent = [...days].sort().reverse().slice(0, 3);
  const plan = info?.plan.plan;
  const choices = info?.plan.choices ?? [];
  return (
    <>
      {person && planError && <Alert kind="error">{planError}</Alert>}
      {person && plan && <ProgramToday gym={gym} plan={plan} exercises={page.exercises} sets={sets ?? []} waiting={waitingIds(queue, person.id)} today={page.today} />}
      {person && choices.length > 0 && !choosing && (
        <button className="btn btn-secondary btn-block" type="button" onClick={() => setChoosing(true)}>
          {plan ? "Change program" : "Choose a program"}
        </button>
      )}
      {person && choosing && (
        <section className="card stack" aria-labelledby="choose-title">
          <h2 id="choose-title" style={{ margin: 0 }}>Choose a program</h2>
          <ul className="visit-list">
            {choices.map((c) => (
              <li key={c.id} className="lines">
                <strong>{c.program.name}</strong>
                {c.program.about && <span>{c.program.about}</span>}
                <button className="btn" style={{ justifySelf: "start" }} type="button" onClick={() => void choose(c.id)}>
                  Start<span className="visually-hidden"> {c.program.name}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="row">
            {plan && <button className="btn btn-secondary" type="button" onClick={() => void choose(null)}>Stop my program</button>}
            <button className="btn btn-secondary" type="button" onClick={() => setChoosing(false)}>Close</button>
          </div>
        </section>
      )}
      {person && <MyTeam key={person.id} gym={gym} personId={person.id} canAdd={person.access === "full"} />}
      <section className="stack" aria-labelledby="exercises-title">
        <h2 id="exercises-title" style={{ margin: 0 }}>Exercises</h2>
        <div className="field">
          <label htmlFor="exercise-search">Find an exercise</label>
          <input id="exercise-search" type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <p role="status" className="hint" style={{ margin: 0 }}>
          {page.exercises.length === 0 ? "No exercises have been added yet." : words.length ? `${list.length} ${list.length === 1 ? "match" : "matches"}.` : ""}
        </p>
        <ul className="visit-list">
          {list.map((e) => (
            <li key={e.id} className="row" style={{ justifyContent: "space-between" }}>
              <Link to={`/workout/${gym}/${e.code}`}>{e.name}</Link>
              {e.broken ? <span className="badge badge-warn">Reported broken</span> : <span className="muted">{e.equipment}</span>}
            </li>
          ))}
        </ul>
      </section>
      {person && (
        <section className="stack" aria-labelledby="past-title">
          <h2 id="past-title" style={{ margin: 0 }}>{page.people.length > 1 ? `${person.name}'s workouts` : "Your workouts"}</h2>
          <div className="row">
            <Link className="btn btn-secondary" to={`/workout/${gym}/progress`}>Progress and goals</Link>
            {page.videos && <Link className="btn btn-secondary" to={`/workout/${gym}/videos`}>Form checks</Link>}
          </div>
          {person.access === "look" && <Alert kind="info">You can look at your workouts but not add to them, because your membership isn't active.</Alert>}
          {info?.error ? <Alert kind="info">{info.error}</Alert> : !sets ? <p role="status">Loading…</p> : sets.length === 0 ? <p className="muted">Nothing logged yet. Open an exercise, or scan the code on a machine.</p> : null}
          {sets && <WorkoutDays sets={all ? sets : sets.filter((s) => recent.includes(s.day))} today={page.today} />}
          {!all && days.size > 3 && (
            <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" onClick={() => setAll(true)}>
              Show older workouts
            </button>
          )}
        </section>
      )}
    </>
  );
}

type Panel = "none" | "hurts" | "broken";

function ExerciseView({ gym, page, e, person, info, queue, justSent, settled, saved, add, setQueue, onRemoved }: { gym: string; page: GymPage; e: PublicExercise; person: WorkoutPerson | null; info: Mine; queue: Waiting[]; justSent: WaitingSet[]; settled: (ids: string[]) => void; saved: number; add: (w: Waiting) => void; setQueue: () => void; onRemoved: () => void }) {
  const [log, setLog] = useState<ExerciseLog | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>("none");
  const [said, setSaid] = useState("");
  const [reported, setReported] = useState(false);
  const [round, setRound] = useState(0);
  /** The best before this visit to the page, and since: a set that beats it is a personal best. */
  const [bestNow, setBestNow] = useState<SetEntry | null>(null);
  const id = person?.id;
  const latestSent = useRef(justSent);
  latestSent.current = justSent;

  useEffect(() => {
    if (!id) return;
    let on = true;
    const before = latestSent.current.filter((s) => s.exerciseId === e.id).map((s) => s.id);
    workouts
      .exercise(gym, id, e.id)
      .then((r) => on && (setLog(r), setLogError(null), settled(before)))
      .catch((err) => on && setLogError(say(err, "What you did last time shows when there's signal.")));
    return () => {
      on = false;
    };
  }, [gym, id, e.id, saved, round, settled]);

  const notListed = (x: Waiting): x is WaitingSet => x.kind === "set" && x.personId === id && x.exerciseId === e.id && !log?.today.some((s) => s.id === x.id);
  const unsent = queue.filter(notListed);
  const today: Array<{ id: string; set: SetEntry; sent: boolean }> = [...(log?.today ?? []).map((s) => ({ id: s.id, set: s.set, sent: true })), ...justSent.filter(notListed).map((x) => ({ id: x.id, set: x.set, sent: true })), ...unsent.map((x) => ({ id: x.id, set: x.set, sent: false }))];
  const latest = today.at(-1)?.set ?? log?.last?.sets[0]?.set;

  const day = info?.plan.plan ? todaysDay(info.plan.plan.program, info.sets ?? [], [...waitingIds(queue, id), ...(today.length ? [e.id] : [])], page.today) : null;
  const at = day ? day.items.findIndex((x) => x.exerciseId === e.id) : -1;
  const planned: ProgramItem | undefined = day?.items[at];
  const after = day && at >= 0 ? day.items.slice(at + 1).map((x) => page.exercises.find((y) => y.id === x.exerciseId)).find((x) => !!x) : undefined;

  async function takeBack(s: { id: string; sent: boolean }) {
    try {
      if (s.sent) {
        await workouts.removeSet(gym, id!, s.id);
        settled([s.id]);
        setLog((l) => l && { ...l, today: l.today.filter((x) => x.id !== s.id) });
      } else {
        dropWaiting(gym, [s.id]);
        setQueue();
      }
      setRound((n) => n + 1);
      onRemoved();
      setSaid("Set removed.");
    } catch (err) {
      setSaid(say(err, NO_SIGNAL));
    }
  }

  return (
    <>
      {(e.broken || reported) && <Alert kind="info">{reported ? "Thank you. The team has been told." : "This has been reported broken. The team knows."}</Alert>}
      {person && (
        <section className="card stack" aria-labelledby="log-title">
          <h2 id="log-title" style={{ margin: 0 }}>{page.people.length > 1 ? `${person.name}'s sets` : "Your sets"}</h2>
          {planned && (
            <p style={{ margin: 0 }}>
              <strong>Your program:</strong> {planned.sets} {planned.sets === 1 ? "set" : "sets"}{planned.target && ` of ${planned.target}`}{planned.note && `. ${planned.note}`}
            </p>
          )}
          {logError ? (
            <p className="hint" style={{ margin: 0 }}>{logError}</p>
          ) : !log ? (
            <p role="status" style={{ margin: 0 }}>Loading…</p>
          ) : log.last ? (
            <p style={{ margin: 0 }}>
              <strong>Last time</strong> ({longDate(log.last.day)}): {log.last.sets.map((s) => setText(e.measure, s.set)).join(", ")}
            </p>
          ) : (
            <p className="muted" style={{ margin: 0 }}>{today.length ? "This is your first day on this one." : "You haven't done this one yet."}</p>
          )}
          {today.length > 0 && (
            <>
              <h3 style={{ margin: 0 }}>Today</h3>
              <ol className="workout-lines" aria-label="Today's sets">
                {today.map((s, i) => (
                  <li key={s.id} className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      Set {i + 1}: <strong>{setText(e.measure, s.set)}</strong>
                      {!s.sent && <span className="hint"> (on this phone)</span>}
                    </span>
                    {person.access === "full" && (
                      <button className="btn btn-secondary" type="button" onClick={() => void takeBack(s)}>
                        Remove<span className="visually-hidden"> set {i + 1}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            </>
          )}
          <p role="status" className={said ? "hint" : "visually-hidden"} style={{ margin: 0 }}>{said}</p>
          {person.access === "full" ? (
            <SetForm
              measure={e.measure}
              start={latest}
              onSave={(set) => {
                add({ kind: "set", id: crypto.randomUUID(), personId: person.id, exerciseId: e.id, at: new Date().toISOString(), set });
                const before = bestNow ?? log?.best;
                const record = !!before && beats(e.measure, set, before);
                if (record || !before) setBestNow(set);
                setSaid(`Set ${today.length + 1} saved: ${setText(e.measure, set)}.${record ? " A new personal best!" : ""}`);
              }}
            />
          ) : (
            <Alert kind="info">You can look at your workouts but not add to them, because your membership isn't active.</Alert>
          )}
        </section>
      )}
      {after && (
        <p style={{ margin: 0 }}>
          Next in your program: <Link to={`/workout/${gym}/${after.code}`}>{after.name}</Link>
        </p>
      )}
      {person && panel !== "hurts" && (
        <button className="btn btn-danger btn-block" type="button" onClick={() => setPanel("hurts")}>
          This hurts
        </button>
      )}
      {person && panel === "hurts" && <Hurts gym={gym} page={page} e={e} person={person} add={add} onClose={() => setPanel("none")} />}
      <section className="card stack" aria-labelledby="how-title">
        <h2 id="how-title" style={{ margin: 0 }}>How to do it</h2>
        {e.photoUrl && <img className="exercise-photo" src={e.photoUrl} alt={`How to use: ${e.name}`} />}
        {e.clipUrl && <VideoPlayer key={e.clipUrl} src={e.clipUrl} name={`How to use: ${e.name}`} />}
        {e.howTo ? (
          <ol className="how-to">
            {e.howTo.split("\n").filter((l) => l.trim()).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        ) : (
          <p className="muted" style={{ margin: 0 }}>Ask the team to show you.</p>
        )}
        {e.videoUrl && (
          <a className="btn btn-secondary" style={{ justifySelf: "start" }} href={e.videoUrl} target="_blank" rel="noreferrer">
            Watch the video<span className="visually-hidden"> (opens a new tab)</span>
          </a>
        )}
      </section>
      {panel === "broken" ? (
        <Broken gym={gym} e={e} onDone={() => { setReported(true); setPanel("none"); }} onCancel={() => setPanel("none")} />
      ) : (
        !reported && (
          <button className="btn btn-secondary btn-block" type="button" onClick={() => setPanel("broken")}>
            Report it broken
          </button>
        )
      )}
    </>
  );
}

function Broken({ gym, e, onDone, onCancel }: { gym: string; e: PublicExercise; onDone: () => void; onCancel: () => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    try {
      await workouts.broken(gym, e.code, note.trim());
      onDone();
    } catch (err) {
      setError(say(err, NO_SIGNAL));
      setBusy(false);
    }
  }
  return (
    <form className="card stack" onSubmit={submit} noValidate aria-labelledby="broken-title">
      <h2 id="broken-title" ref={title} tabIndex={-1} style={{ margin: 0 }}>Report it broken</h2>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="field">
        <label htmlFor="broken-note">What's wrong? (optional)</label>
        <span className="hint" id="broken-hint">Only about the machine, please.</span>
        <textarea id="broken-note" rows={3} maxLength={500} aria-describedby="broken-hint" value={note} onChange={(ev) => setNote(ev.target.value)} />
      </div>
      <button className="btn btn-block" type="submit" disabled={busy}>{busy ? "Sending…" : "Tell the team"}</button>
      <button className="btn btn-secondary btn-block" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function Hurts({ gym, page, e, person, add, onClose }: { gym: string; page: GymPage; e: PublicExercise; person: WorkoutPerson; add: (w: Waiting) => void; onClose: () => void }) {
  const [region, setRegion] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [told, setTold] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), [told]);
  // Worked out on the phone from the approved list, so it's there with no signal too.
  const swaps = swapsFor(e.swaps.map((id) => page.exercises.find((x) => x.id === id)).filter((x): x is PublicExercise => !!x && !x.broken), region);
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!region) return setError("Choose where it hurts.");
    add({ kind: "hurt", id: crypto.randomUUID(), personId: person.id, exerciseId: e.id, at: new Date().toISOString(), region, note: note.trim() });
    setTold(true);
  }
  return (
    <section className="card stack" aria-labelledby="hurts-title">
      <h2 id="hurts-title" ref={title} tabIndex={-1} style={{ margin: 0 }}>{told ? "Try something else" : "This hurts"}</h2>
      <Alert kind="error">{HURTS_ADVICE}</Alert>
      {told ? (
        <>
          <p style={{ margin: 0 }}>Your trainer or the gym's owner will see this in the app, as soon as this phone has signal. If you need help now, ask someone here.</p>
          {swaps.length ? (
            <>
              <p style={{ margin: 0 }}>{page.business} suggests one of these instead. They don't put load on the spot that hurts:</p>
              <ul className="visit-list">
                {swaps.map((s) => (
                  <li key={s.id}>
                    <Link to={`/workout/${gym}/${s.code}`}>{s.name}</Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p style={{ margin: 0 }}>There's no swap in the list for this spot. Rest it, and ask a trainer what to do instead.</p>
          )}
          <button className="btn btn-secondary btn-block" type="button" onClick={onClose}>Close</button>
        </>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
          <SpotPicker value={region} onChange={(r) => { setRegion(r); setError(undefined); }} error={error} />
          <div className="field">
            <label htmlFor="hurt-note">Anything to add? (optional)</label>
            <textarea id="hurt-note" rows={2} maxLength={500} value={note} onChange={(ev) => setNote(ev.target.value)} />
          </div>
          <button className="btn btn-block" type="submit">Tell my trainer and show a swap</button>
          <button className="btn btn-secondary btn-block" type="button" onClick={onClose}>Cancel</button>
        </form>
      )}
    </section>
  );
}
