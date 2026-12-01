import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, onSessionLocked, type Me } from "./api";

interface SessionValue {
  me: Me | null;
  /** Set while the session is locked: the lock screen shows, nothing else. */
  locked: { firstName: string } | null;
  lock: () => Promise<void>;
  loading: boolean;
  refresh: () => Promise<Me | null>;
  signOut: (reason?: string) => Promise<void>;
  signedOutReason: string | null;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [signedOutReason, setSignedOutReason] = useState<string | null>(null);
  const [locked, setLocked] = useState<{ firstName: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api<Me | { locked: true; firstName: string }>("/api/auth/me");
      if ("locked" in data) {
        // Locked: hold nothing from the session in memory while the lock screen shows.
        setMe(null);
        setLocked({ firstName: data.firstName });
        return null;
      }
      setLocked(null);
      setMe(data);
      setSignedOutReason(null);
      return data;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setMe(null);
        setLocked(null);
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const signOut = useCallback(async (reason?: string) => {
    await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
    setMe(null);
    setLocked(null);
    setSignedOutReason(reason ?? null);
  }, []);

  const lock = useCallback(async () => {
    await api("/api/auth/lock", { body: {} }).catch(() => {});
    await refresh();
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  // If the server locked the session (idle on another tab, for example), show the lock screen.
  useEffect(() => onSessionLocked(() => void refresh()), [refresh]);

  return <SessionContext.Provider value={{ me, locked, lock, loading, refresh, signOut, signedOutReason }}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}
