import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

/** Sales in progress (owner, 2026-12-20): saved on the server as Checkout and Quick sale are filled in. */
export type DraftScreen = "checkout" | "quick_sale";
export interface DraftSummary {
  id: string;
  screen: DraftScreen;
  clientName: string | null;
  totalCents: number;
  startedBy: string;
  updatedAt: string;
}
export interface Draft<T> {
  id: string;
  screen: DraftScreen;
  clientId: string | null;
  totalCents: number;
  updatedAt: string;
  data: T;
}

export const saleDrafts = {
  list: (b: string) => api<{ drafts: DraftSummary[] }>(`/api/businesses/${b}/sale-drafts`),
  get: <T>(b: string, id: string) => api<Draft<T>>(`/api/businesses/${b}/sale-drafts/${id}`),
  remove: (b: string, id: string) => api(`/api/businesses/${b}/sale-drafts/${id}`, { method: "DELETE" }),
};

/** Where a sale in progress is picked up. */
export const draftLink = (d: Pick<DraftSummary, "id" | "screen">) => (d.screen === "quick_sale" ? `/quick-sale?draft=${d.id}` : `/checkout?draft=${d.id}`);

export type SaveState = "idle" | "saving" | "saved" | "offline" | "gone";

/**
 * Saves the sale a second after each change, and keeps trying when the signal drops (every 5
 * seconds, and as soon as the phone is back online). Nothing is saved until `ready`. The sale's id
 * is picked here, so a save tried again after a lost reply never makes a second one.
 */
export function useDraftSaver(businessId: string | undefined, screen: DraftScreen, snapshot: { clientId: string | null; totalCents: number; data: object }, ready: boolean, initialId: string | null = null) {
  const [draftId, setDraftId] = useState<string | null>(initialId);
  const [state, setState] = useState<SaveState>("idle");
  const idRef = useRef<string | null>(initialId);
  const created = useRef(!!initialId);
  const pending = useRef<string | null>(null);
  const running = useRef(false);
  const stopped = useRef(false);
  const key = JSON.stringify(snapshot);

  const flush = useCallback(async () => {
    if (!businessId || running.current || pending.current === null || stopped.current) return;
    running.current = true;
    const sent = pending.current;
    const body = { screen, ...JSON.parse(sent) };
    let ok = false;
    // "Saving" shows only while all is well; after a failure the warning stays until a save works.
    setState((st) => (st === "offline" ? st : "saving"));
    // On a bad signal a request can hang: give each save 8 seconds, then try again later.
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      if (created.current) {
        await api(`/api/businesses/${businessId}/sale-drafts/${idRef.current}`, { method: "PUT", body, signal: ctl.signal });
      } else {
        idRef.current ??= crypto.randomUUID();
        await api(`/api/businesses/${businessId}/sale-drafts`, { body: { ...body, id: idRef.current }, signal: ctl.signal });
        created.current = true;
        if (!stopped.current) setDraftId(idRef.current);
      }
      if (pending.current === sent) pending.current = null;
      ok = true;
      setState("saved");
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.code === "already_finished")) {
        // Finished or thrown away on another device: stop, and say so.
        stopped.current = true;
        pending.current = null;
        setState("gone");
      } else {
        // A refusal (bad data) won't get better by trying again; a lost connection will.
        if (err instanceof ApiError && err.status < 500) pending.current = null;
        setState("offline");
      }
    } finally {
      clearTimeout(timer);
      running.current = false;
    }
    // A change made while saving goes right after; after a failure, wait for the retry (every 5 seconds, or back online).
    if (ok && pending.current !== null && !stopped.current) void flush();
  }, [businessId, screen]);

  useEffect(() => {
    if (!ready) return;
    pending.current = key;
    const t = setTimeout(() => void flush(), 800);
    return () => clearTimeout(t);
  }, [key, ready, flush]);

  useEffect(() => {
    const retry = () => void flush();
    const every = setInterval(() => {
      if (pending.current !== null) retry();
    }, 5000);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(every);
      window.removeEventListener("online", retry);
    };
  }, [flush]);

  /** The sale's id, even while its first save is still on the way (null before anything was saved). */
  const currentId = useCallback(() => idRef.current, []);
  /** Stops saving (the sale is being finished or was thrown away). */
  const stop = useCallback(() => {
    stopped.current = true;
    pending.current = null;
  }, []);
  /** Saves again (finishing the sale didn't work). */
  const resume = useCallback(() => {
    stopped.current = false;
    pending.current = key;
    void flush();
  }, [key, flush]);
  /** Saves now and waits (up to 3 seconds): the sale's id, to hand on. */
  const settle = useCallback(async (): Promise<string | null> => {
    if (ready) pending.current = key;
    void flush();
    for (let i = 0; i < 60 && (running.current || pending.current !== null); i++) await new Promise((r) => setTimeout(r, 50));
    return created.current ? idRef.current : null;
  }, [key, ready, flush]);

  return { draftId, state, stop, resume, settle, currentId };
}
