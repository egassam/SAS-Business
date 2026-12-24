import type { SoapContent } from "@sas/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

export interface Note {
  id: string;
  clientId: string;
  clientName: string;
  appointmentId: string | null;
  visitDate: string | null;
  createdAt: string;
  updatedAt: string;
  author: string;
  signedAt: string | null;
  signedBy: string | null;
  content: SoapContent;
  addenda: Array<{ author: string; text: string; createdAt: string }>;
  canWrite: boolean;
}

export interface ClientDetail {
  id: string;
  name: string;
  phone: string;
  email: string;
  emailReminders: boolean;
  /** The client agreed to text reminders. */
  textOk: boolean;
  marketingEmails: boolean;
  /** An organization: staff may book it at overlapping times, each with a different staff member. */
  multiBooking: boolean;
  /** "MM-DD", or "" when not added. */
  birthday: string;
  /** The whole date of birth they gave in the client portal, or "". */
  birthDate: string;
  referredBy: { id: string; name: string } | null;
  /** Front desk view: no notes or clinical details. */
  limited?: boolean;
  /** Open through emergency access (until when), or null. */
  emergency?: { id: string; expiresAt: string } | null;
  noShows: string[];
  lateCancels: string[];
  fees: Array<{ id: string; kind: "no_show" | "late_cancel"; date: string; cents: number; status: "owed" | "paid" | "waived" | "invoiced" }>;
  notes: Array<{ id: string; date: string; signed: boolean; preview: string }>;
  /** The trainer's forms for personal training visits. */
  visitForms: Array<{ id: string; date: string; finished: boolean; preview: string }>;
  comesFor: { training: boolean; other: boolean };
}

/** A visit of the person's own that still needs its SOAP note (owner, 2026-12-20). */
export interface NoteToFinish {
  appointmentId: string;
  date: string;
  startMinute: number;
  clientId: string;
  clientName: string;
  serviceName: string | null;
  noteId: string | null;
  /** Personal training: the visit form instead of a SOAP note. */
  training: boolean;
  /** A lesson: attendance and a lesson note instead of a SOAP note. */
  lesson?: boolean;
}

export const notes = {
  get: (b: string, id: string) => api<Note>(`/api/businesses/${b}/notes/${id}`),
  toFinish: (b: string) => api<{ visits: NoteToFinish[] }>(`/api/businesses/${b}/notes/to-finish`),
  /** Starts the visit's note, or opens the one it already has: the note's id. */
  startForVisit: async (b: string, v: { clientId: string; appointmentId: string; date: string }) => {
    try {
      return (await api<{ id: string }>(`/api/businesses/${b}/notes`, { body: { clientId: v.clientId, appointmentId: v.appointmentId, visitDate: v.date } })).id;
    } catch (err) {
      if (err instanceof ApiError && err.code === "note_exists") return err.data.noteId as string;
      throw err;
    }
  },
  startDate: (b: string) => api<{ date: string }>(`/api/businesses/${b}/notes/start-date`),
  saveStartDate: (b: string, date: string) => api<{ date: string }>(`/api/businesses/${b}/notes/start-date`, { method: "PUT", body: { date } }),
  phrases: (b: string) => api<{ phrases: string[] }>(`/api/businesses/${b}/notes/phrases`),
  savePhrases: (b: string, phrases: string[]) => api<{ phrases: string[] }>(`/api/businesses/${b}/notes/phrases`, { method: "PUT", body: { phrases } }),
  client: (b: string, id: string) => api<ClientDetail>(`/api/businesses/${b}/clients/${id}`),
};

export type NoteSaveState = "idle" | "saving" | "saved" | "offline" | "locked";

/**
 * Saves a draft note as it's typed (owner, 2026-12-20): a second and a half after a change, and right away when
 * the phone locks or the page is left. When the signal drops it keeps trying (every 5 seconds, and as soon as
 * the phone is back online). Nothing is saved until `ready`, and the content as loaded isn't saved again.
 */
export function useNoteSaver(url: string | null, content: object | null, ready: boolean) {
  const [state, setState] = useState<NoteSaveState>("idle");
  const pending = useRef<string | null>(null);
  const running = useRef(false);
  const stopped = useRef(false);
  const loaded = useRef<string | null>(null);
  const changed = useRef(false);
  const key = content ? JSON.stringify(content) : null;

  const flush = useCallback(async () => {
    if (!url || running.current || pending.current === null || stopped.current) return;
    running.current = true;
    const sent = pending.current;
    setState((st) => (st === "offline" ? st : "saving"));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    let ok = false;
    try {
      await api(url, { method: "PUT", body: { content: JSON.parse(sent), auto: true }, signal: ctl.signal });
      if (pending.current === sent) pending.current = null;
      ok = true;
      setState("saved");
    } catch (err) {
      if (err instanceof ApiError && (err.code === "note_signed" || err.status === 404)) {
        stopped.current = true;
        pending.current = null;
        setState("locked");
      } else {
        if (err instanceof ApiError && err.status < 500) pending.current = null;
        setState("offline");
      }
    } finally {
      clearTimeout(timer);
      running.current = false;
    }
    if (ok && pending.current !== null && !stopped.current) void flush();
  }, [url]);

  useEffect(() => {
    if (!ready || key === null) return;
    if (loaded.current === null) {
      loaded.current = key; // as loaded: nothing to save
      return;
    }
    if (key === loaded.current && !changed.current) return;
    changed.current = true;
    pending.current = key;
    const t = setTimeout(() => void flush(), 1500);
    return () => clearTimeout(t);
  }, [key, ready, flush]);

  useEffect(() => {
    const retry = () => void flush();
    const every = setInterval(() => {
      if (pending.current !== null) retry();
    }, 5000);
    // The phone locks or the app goes to the background: save now, without waiting.
    const hidden = () => {
      if (document.visibilityState === "hidden") retry();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", retry);
    return () => {
      clearInterval(every);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", retry);
      // Leaving the note in the app: send what's left.
      retry();
    };
  }, [flush]);

  /** Saves now and waits (up to 8 seconds): whether everything is saved. */
  const settle = useCallback(async (): Promise<boolean> => {
    if (ready && key !== null && (changed.current || key !== loaded.current)) pending.current = key;
    void flush();
    for (let i = 0; i < 160 && (running.current || pending.current !== null); i++) {
      await new Promise((r) => setTimeout(r, 50));
      if (!running.current && pending.current !== null) break; // the save didn't go through
    }
    return pending.current === null && !running.current;
  }, [key, ready, flush]);
  /** Stops saving (signed or deleted). */
  const stop = useCallback(() => {
    stopped.current = true;
    pending.current = null;
  }, []);

  return { state, settle, stop, unsaved: () => pending.current !== null || running.current };
}
