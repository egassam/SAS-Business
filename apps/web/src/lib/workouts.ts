import type { ClientVisit } from "./training";
import type { Best, BodyEntry, Checkin, Goal, LoadArea, Measure, Program, ProgramAsk, SetEntry } from "@sas/core";
import { api, apiInBackground, ApiError, type BrandPalette } from "./api";

export interface Exercise { id: string; code: string; name: string; equipment: string; measure: Measure; areas: LoadArea[]; howTo: string; videoUrl: string | null; photoUrl: string | null; clipUrl: string | null; swaps: string[]; clipState?: VideoState | null }
export interface PublicExercise extends Exercise { broken: boolean }
export type VideoState = "processing" | "ready" | "failed";
export interface WorkoutPerson { id: string; name: string; access: "full" | "look" }
export interface GymPage { business: string; palette: BrandPalette | null; today: string; people: WorkoutPerson[]; exercises: PublicExercise[]; videos?: boolean; portalPath?: string | null; /** Opened from the client portal: signed in only as long as it is, so nothing about the person is kept on the phone. */ withPortal?: boolean }
export interface LoggedSet { id: string; exerciseId: string; name: string; measure: Measure; day: string; at: string; set: SetEntry; byTrainer: boolean }
export interface ExerciseLog { today: LoggedSet[]; last: { day: string; sets: LoggedSet[] } | null; best: SetEntry | null }

export interface Plan { id: string; program: Program; self: boolean; startedAt: string }
export interface Progress {
  today: string;
  canAdd: boolean;
  /** Measurements and photos: open, asked for 18 or older first, or closed (under 18). */
  body: "ok" | "ask" | "minor";
  keptUntil: string | null;
  bests: Best[];
  goals: Array<{ id: string; goal: Goal; reachedOn: string | null }>;
  measures: Array<{ id: string; day: string; body: BodyEntry; byTrainer: boolean }>;
  photosOpen: boolean;
  photos: Array<{ id: string; day: string }>;
  viewers: Array<{ userId: string; name: string; sees: boolean }>;
}
export type NewGoal = { kind: "own"; text: string; by: string | null } | { kind: "lift"; exerciseId: string; weight: number; by: string | null };
/** Progress works the same from the person's phone and from the team's side; only the address differs. */
export const progressAt = (base: string) => ({
  base,
  get: () => api<Progress>(`${base}/progress`),
  age: (adult: boolean) => api(`${base}/age`, { body: { adult } }),
  addMeasure: (day: string, body: BodyEntry) => api(`${base}/measures`, { body: { day, body } }),
  removeMeasure: (id: string) => api(`${base}/measures/${id}`, { method: "DELETE" }),
  addGoal: (goal: NewGoal) => api(`${base}/goals`, { body: goal }),
  markGoal: (id: string, reached: boolean) => api(`${base}/goals/${id}`, { method: "PUT", body: { reached } }),
  removeGoal: (id: string) => api(`${base}/goals/${id}`, { method: "DELETE" }),
  addPhoto: (image: string) => api(`${base}/photos`, { body: { image } }),
  removePhoto: (id: string) => api(`${base}/photos/${id}`, { method: "DELETE" }),
  sharePhotos: (userIds: string[]) => api(`${base}/photo-viewers`, { method: "PUT", body: { userIds } }),
});
export type ProgressApi = ReturnType<typeof progressAt>;
/** Form checks: a member films a set for one trainer they pick, who writes back. */
interface FormCheck { id: string; exercise: string | null; note: string; reply: string | null; sentAt: string; repliedAt: string | null; video: VideoState | "gone" }
export interface MyFormCheck extends FormCheck { trainer: string; closed: boolean }
export interface TeamFormCheck extends FormCheck { clientId: string; name: string }
export interface MyFormChecks { on: boolean; age: "ok" | "ask" | "minor"; canAdd: boolean; people: Array<{ userId: string; name: string }>; checks: MyFormCheck[] }
/** Time a trainer sets aside each week to answer videos. */
export interface VideoTime { id: string; weekday: number; startMinute: number; durationMinutes: number }
export interface MyTeamInfo { trainers: string[]; week: string; checkin: (Checkin & { seen: boolean }) | null; notesOk: boolean; visits: ClientVisit[] }
export interface TeamNotesInfo { ok: boolean; byClient: boolean; hasTrainer: boolean; notes: Array<{ id: string; text: string; at: string; by: string; mine: boolean }> }
export interface NewCheckin { id: string; clientId: string; name: string; week: string; answers: Checkin }
export interface Slipping { clientId: string; name: string; reasons: string[]; phone: string | null; lastSent: string | null; message: string; cantEmail: string | null }
export interface PlanInfo { plan: Plan | null; choices: Array<{ id: string; program: Program }> }
export interface SavedProgram extends Program { id: string; forMembers: boolean }

// ---- The member's phone ---------------------------------------------------------------
const w = (gym: string) => `/api/workouts/${encodeURIComponent(gym)}`;
export const workouts = {
  page: (gym: string) => api<GymPage>(w(gym)),
  code: (gym: string, email: string) => api<{ sentTo: string }>(`${w(gym)}/code`, { body: { email } }),
  login: (gym: string, email: string, code: string) => api<{ people: WorkoutPerson[] }>(`${w(gym)}/login`, { body: { email, code } }),
  logout: (gym: string) => api(`${w(gym)}/logout`, { body: {} }),
  broken: (gym: string, code: string, note: string) => api(`${w(gym)}/exercises/${code}/broken`, { body: { note } }),
  exercise: (gym: string, person: string, exercise: string) => api<ExerciseLog>(`${w(gym)}/people/${person}/exercises/${exercise}`),
  history: (gym: string, person: string) => api<{ sets: LoggedSet[] }>(`${w(gym)}/people/${person}/history`),
  plan: (gym: string, person: string) => api<PlanInfo>(`${w(gym)}/people/${person}/plan`),
  choosePlan: (gym: string, person: string, programId: string | null) => api(`${w(gym)}/people/${person}/plan`, { method: "PUT", body: { programId } }),
  team: (gym: string, person: string) => api<MyTeamInfo>(`${w(gym)}/people/${person}/team`),
  checkin: (gym: string, person: string, answers: Checkin) => api(`${w(gym)}/people/${person}/checkin`, { method: "PUT", body: answers }),
  notesOk: (gym: string, person: string, ok: boolean) => api(`${w(gym)}/people/${person}/notes-ok`, { method: "PUT", body: { ok } }),
  progress: (gym: string, person: string) => progressAt(`${w(gym)}/people/${person}`),
  formChecks: (gym: string, person: string) => api<MyFormChecks>(`${w(gym)}/people/${person}/form-checks`),
  newFormCheck: (gym: string, person: string, body: { trainerId: string; exerciseId: string | null; note: string }) => api<{ id: string }>(`${w(gym)}/people/${person}/form-checks`, { body }),
  formCheckVideo: (gym: string, person: string, id: string) => `${w(gym)}/people/${person}/form-checks/${id}/video`,
  deleteFormCheck: (gym: string, person: string, id: string) => api(`${w(gym)}/people/${person}/form-checks/${id}`, { method: "DELETE" }),
  removeSet: (gym: string, person: string, id: string) => api(`${w(gym)}/people/${person}/sets/${id}`, { method: "DELETE" }),
};

/** Whose workouts to open first, chosen in the client portal by someone whose family shares one email. This tab only; an id. */
const PERSON_KEY = "sas-workout-person";
export const firstPerson = {
  set: (id: string) => {
    try {
      sessionStorage.setItem(PERSON_KEY, id);
    } catch {
      // They choose on the page instead.
    }
  },
  get: () => {
    try {
      return sessionStorage.getItem(PERSON_KEY);
    } catch {
      return null;
    }
  },
};

/** No answer at all: no signal, or the server can't be reached. */
export const noSignal = (err: unknown) => !(err instanceof ApiError);

/**
 * What waits on this phone until it's sent. Kept in the browser's own storage, so closing the page or losing signal
 * never loses a set; taken out as soon as the server has it. Only on the person's own signed-in phone.
 */
export type Waiting =
  | { kind: "set"; id: string; personId: string; exerciseId: string; at: string; set: SetEntry }
  | { kind: "hurt"; id: string; personId: string; exerciseId: string; at: string; region: string; note: string };

const memory = new Map<string, string>();
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key) ?? memory.get(key) ?? null;
    } catch {
      return memory.get(key) ?? null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
      memory.delete(key);
    } catch {
      memory.set(key, value);
    }
  },
  remove(key: string) {
    memory.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {
      // Nothing was stored.
    }
  },
};
const queueKey = (gym: string) => `sas-workout-queue:${gym}`;
const pageKey = (gym: string) => `sas-workout-page:${gym}`;
const read = <T,>(key: string): T | null => {
  try {
    return JSON.parse(store.get(key) ?? "null") as T | null;
  } catch {
    return null;
  }
};

/** The server takes a set for up to 14 days; after that nothing could save it, so it doesn't stay on the phone either. */
const KEEP_MS = 14 * 86_400_000;
export const waiting = (gym: string): Waiting[] => (read<Waiting[]>(queueKey(gym)) ?? []).filter((x) => Date.parse(x.at) > Date.now() - KEEP_MS);
const save = (gym: string, q: Waiting[]) => (q.length ? store.set(queueKey(gym), JSON.stringify(q)) : store.remove(queueKey(gym)));
export const addWaiting = (gym: string, item: Waiting) => save(gym, [...waiting(gym), item]);
export const dropWaiting = (gym: string, ids: string[]) => save(gym, waiting(gym).filter((x) => !ids.includes(x.id)));

/** The gym's page as last seen, so a machine still opens with no signal. */
export const rememberPage = (gym: string, page: GymPage) => store.set(pageKey(gym), JSON.stringify(page.withPortal ? { ...page, people: [], portalPath: null, withPortal: false } : page));
export const rememberedPage = (gym: string): GymPage | null => read<GymPage>(pageKey(gym));
/** Each person's program, so it's there with no signal. */
const planKey = (gym: string) => `sas-workout-plans:${gym}`;
export const rememberPlan = (gym: string, person: string, plan: Plan | null) => store.set(planKey(gym), JSON.stringify({ ...read<Record<string, Plan | null>>(planKey(gym)), [person]: plan }));
export const rememberedPlan = (gym: string, person: string): Plan | null => read<Record<string, Plan | null>>(planKey(gym))?.[person] ?? null;
/** When the phone turns out to be signed out (their email changed, say), their programs go too. */
export const forgetPlans = (gym: string) => store.remove(planKey(gym));
/** Signing out leaves nothing about the person on the phone. */
export const forgetPhone = (gym: string) => {
  store.remove(queueKey(gym));
  store.remove(pageKey(gym));
  store.remove(planKey(gym));
};

export type WaitingSet = Extract<Waiting, { kind: "set" }>;
export interface SendResult {
  sent: number;
  /** The sets the server took, so the screen keeps showing them until it has read its list again. */
  sets: WaitingSet[];
  /** What the server said no to for good, in words. */
  refused: string[];
  problem: "none" | "no_signal" | "signed_out" | "look_only" | "other";
}
const sending = new Map<string, Promise<SendResult>>();

/** Sends what's waiting for the people signed in here. One at a time per gym; anything not sent stays for the next try. */
export function sendWaiting(gym: string, people: string[]): Promise<SendResult> {
  const running = sending.get(gym);
  if (running) return running;
  const work = (async (): Promise<SendResult> => {
    const out: SendResult = { sent: 0, sets: [], refused: [], problem: "none" };
    const all = waiting(gym).filter((x) => people.includes(x.personId));
    for (const person of new Set(all.map((x) => x.personId))) {
      const mine = all.filter((x) => x.personId === person);
      try {
        for (const h of mine.filter((x) => x.kind === "hurt")) {
          try {
            await api(`${w(gym)}/people/${person}/hurts`, { body: { id: h.id, exerciseId: h.exerciseId, region: h.region, note: h.note } });
            out.sent++;
          } catch (err) {
            if (!(err instanceof ApiError) || (err.status !== 400 && err.code !== "not_found")) throw err;
            out.refused.push(err.message);
          }
          dropWaiting(gym, [h.id]);
        }
        const sets = mine.filter((x) => x.kind === "set");
        for (let i = 0; i < sets.length; i += 100) {
          const batch = sets.slice(i, i + 100);
          const r = await api<{ saved: number; refused: Array<{ id: string; message: string }> }>(`${w(gym)}/people/${person}/sets`, { body: { sets: batch.map(({ id, exerciseId, at, set }) => ({ id, exerciseId, at, set })) } });
          dropWaiting(gym, batch.map((x) => x.id));
          out.sent += batch.length - r.refused.length;
          out.sets.push(...batch.filter((x) => !r.refused.some((y) => y.id === x.id)));
          out.refused.push(...r.refused.map((x) => x.message));
        }
      } catch (err) {
        if (!(err instanceof ApiError)) return { ...out, problem: "no_signal" };
        if (err.status === 401) return { ...out, problem: "signed_out" };
        out.problem = err.code === "look_only" ? "look_only" : "other";
      }
    }
    return out;
  })().finally(() => sending.delete(gym));
  sending.set(gym, work);
  return work;
}

/** Lets the workout pages open with no signal (the built app only; nothing about people is kept by it). */
export function openWithoutSignal(): void {
  if (import.meta.env.PROD && "serviceWorker" in navigator) navigator.serviceWorker.register("/workout-sw.js", { scope: "/workout/" }).catch(() => undefined);
}

// ---- The team -----------------------------------------------------------------------------
export interface BrokenReport { id: string; exerciseId: string; name: string; note: string; at: string }
export interface Hurt { id: string; clientId: string | null; name: string; exercise: string; where: string; note: string; at: string }
export interface FitnessHome { on: boolean; link: string | null; canManage: boolean; canEdit: boolean; videos: { used: number; space: number } | null; exercises: Exercise[]; broken: BrokenReport[] }
export interface ExerciseBody { name: string; equipment: string; measure: Measure; areas: LoadArea[]; howTo: string; videoUrl: string | null; swaps: string[] }
export interface Trainers { on: boolean; minor: boolean; people: Array<{ userId: string; name: string; trainer: boolean; isYou: boolean }>; canSeeWorkouts: boolean; canChooseAnyone: boolean }

const f = (id: string) => `/api/businesses/${id}/fitness`;
export const fitness = {
  home: (id: string) => api<FitnessHome>(f(id)),
  turnOn: (id: string, on: boolean) => api(f(id), { method: "PUT", body: { on } }),
  addStarter: (id: string) => api<{ added: number }>(`${f(id)}/exercises/starter`, { body: {} }),
  add: (id: string, body: ExerciseBody) => api<{ id: string }>(`${f(id)}/exercises`, { body }),
  change: (id: string, exercise: string, body: ExerciseBody) => api(`${f(id)}/exercises/${exercise}`, { method: "PUT", body }),
  remove: (id: string, exercise: string) => api(`${f(id)}/exercises/${exercise}`, { method: "DELETE" }),
  photo: (id: string, exercise: string, image: string | null) => api(`${f(id)}/exercises/${exercise}/photo`, { method: "PUT", body: { image } }),
  clipAt: (id: string, exercise: string) => `${f(id)}/exercises/${exercise}/clip`,
  removeClip: (id: string, exercise: string) => api(`${f(id)}/exercises/${exercise}/clip`, { method: "DELETE" }),
  /** For a screen that checks by itself. */
  homeInBackground: (id: string) => apiInBackground<FitnessHome>(f(id)),
  /** For the Schedule: is it on, and how many videos wait for the person signed in. */
  waiting: (id: string) => api<{ on: boolean; videosOn: boolean; toAnswer: number }>(`${f(id)}/waiting`),
  videoTimes: (id: string, user: string) => api<{ times: VideoTime[] }>(`/api/businesses/${id}/staff/${user}/video-times`),
  addVideoTime: (id: string, user: string, body: Omit<VideoTime, "id">) => api(`/api/businesses/${id}/staff/${user}/video-times`, { body }),
  removeVideoTime: (id: string, user: string, time: string) => api(`/api/businesses/${id}/staff/${user}/video-times/${time}`, { method: "DELETE" }),
  formChecks: (id: string, client?: string) => api<{ checks: TeamFormCheck[] }>(`${f(id)}/form-checks${client ? `?client=${client}` : ""}`),
  formCheckVideo: (id: string, check: string) => `${f(id)}/form-checks/${check}/video`,
  replyFormCheck: (id: string, check: string, text: string) => api<{ emailed: boolean; problem: string | null }>(`${f(id)}/form-checks/${check}/reply`, { body: { text } }),
  signs: (id: string) => api<{ signs: Array<{ id: string; name: string; url: string; qrSvg: string }> }>(`${f(id)}/signs`),
  fixed: (id: string, report: string) => api(`${f(id)}/broken/${report}/fixed`, { body: {} }),
  hurts: (id: string) => api<{ hurts: Hurt[] }>(`${f(id)}/hurts`),
  hurtSeen: (id: string, hurt: string) => api(`${f(id)}/hurts/${hurt}/seen`, { body: {} }),
  people: (id: string) => api<{ people: Array<{ id: string; name: string; lastDay: string | null; yours: boolean }> }>(`${f(id)}/people`),
  person: (id: string, client: string) => api<{ name: string; today: string; sets: LoggedSet[]; plan: Plan | null }>(`${f(id)}/people/${client}`),
  logSet: (id: string, client: string, set: { id: string; exerciseId: string; at: string; set: SetEntry }) => api(`${f(id)}/people/${client}/sets`, { body: { sets: [set] } }),
  removeSet: (id: string, client: string, set: string) => api(`${f(id)}/people/${client}/sets/${set}`, { method: "DELETE" }),
  setPlan: (id: string, client: string, body: { programId?: string; program?: Program }) => api<{ plan: Plan | null }>(`${f(id)}/people/${client}/plan`, { method: "PUT", body }),
  programs: (id: string) => api<{ programs: SavedProgram[] }>(`${f(id)}/programs`),
  addProgram: (id: string, body: Program & { forMembers: boolean }) => api<{ id: string }>(`${f(id)}/programs`, { body }),
  changeProgram: (id: string, program: string, body: Program & { forMembers: boolean }) => api(`${f(id)}/programs/${program}`, { method: "PUT", body }),
  removeProgram: (id: string, program: string) => api(`${f(id)}/programs/${program}`, { method: "DELETE" }),
  addStarterPrograms: (id: string) => api<{ added: number }>(`${f(id)}/programs/starter`, { body: {} }),
  draftProgram: (id: string, ask: ProgramAsk) => api<{ program: Program; provider: string }>(`${f(id)}/programs/draft`, { body: ask }),
  newCheckins: (id: string) => api<{ checkins: NewCheckin[] }>(`${f(id)}/checkins`),
  checkinSeen: (id: string, checkin: string) => api(`${f(id)}/checkins/${checkin}/seen`, { body: {} }),
  checkins: (id: string, client: string) => api<{ checkins: Array<{ id: string; week: string; answers: Checkin; seen: boolean }> }>(`${f(id)}/people/${client}/checkins`),
  slipping: (id: string) => api<{ people: Slipping[] }>(`${f(id)}/slipping`),
  sendMessage: (id: string, client: string, text: string) => api(`${f(id)}/people/${client}/message`, { body: { text } }),
  notes: (id: string, client: string) => api<TeamNotesInfo>(`${f(id)}/clients/${client}/notes`),
  setNotesOk: (id: string, client: string, ok: boolean) => api(`${f(id)}/clients/${client}/notes-ok`, { method: "PUT", body: { ok, clientAgreed: ok } }),
  addNote: (id: string, client: string, text: string) => api(`${f(id)}/clients/${client}/notes`, { body: { text } }),
  removeNote: (id: string, client: string, note: string) => api(`${f(id)}/clients/${client}/notes/${note}`, { method: "DELETE" }),
  progress: (id: string, client: string) => progressAt(`${f(id)}/people/${client}`),
  setMinor: (id: string, client: string, minor: boolean) => api(`${f(id)}/clients/${client}/minor`, { method: "PUT", body: { minor } }),
  trainers: (id: string, client: string) => api<Trainers>(`${f(id)}/clients/${client}/trainers`),
  setTrainers: (id: string, client: string, trainers: string[]) => api(`${f(id)}/clients/${client}/trainers`, { method: "PUT", body: { trainers } }),
};

/** Sets in days, newest day first, each day's exercises in the order they were done. */
export function byDay(sets: LoggedSet[]): Array<{ day: string; exercises: Array<{ id: string; name: string; sets: LoggedSet[] }> }> {
  const days = new Map<string, Map<string, LoggedSet[]>>();
  for (const s of [...sets].reverse()) {
    const d = days.get(s.day) ?? new Map<string, LoggedSet[]>();
    d.set(s.exerciseId, [...(d.get(s.exerciseId) ?? []), s]);
    days.set(s.day, d);
  }
  return [...days.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([day, m]) => ({ day, exercises: [...m.entries()].map(([id, list]) => ({ id, name: list[0]!.name, sets: list })) }));
}
