import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type BusinessDetail } from "./api";
import { useSession } from "./session";

const KEY = "sas.currentBusiness";

export function rememberBusiness(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* storage may be unavailable */
  }
}

function storedBusinessId(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

interface BusinessValue {
  business: BusinessDetail | null;
  reload: () => void;
  error: string | null;
}

const BusinessContext = createContext<BusinessValue>({ business: null, reload: () => {}, error: null });

/** Loads the business the person is working in (they can belong to several) and shares it app-wide. */
export function BusinessProvider({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const [business, setBusiness] = useState<BusinessDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const stored = storedBusinessId();
  const id = me?.businesses.find((b) => b.id === stored)?.id ?? me?.businesses[0]?.id ?? null;

  useEffect(() => {
    if (!id) {
      setBusiness(null);
      return;
    }
    let current = true;
    api<BusinessDetail>(`/api/businesses/${id}`)
      .then((b) => {
        if (!current) return;
        // Keep the same object when nothing changed, so screens that load data for
        // this business don't reload it (and never overwrite what is being typed).
        setBusiness((prev) => (prev && JSON.stringify(prev) === JSON.stringify(b) ? prev : b));
        setError(null);
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
    // Reload when sign-in details change too (for example two-step sign-in turned on).
  }, [id, version, me?.user.mfaEnabled]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return <BusinessContext.Provider value={{ business: id ? business : null, reload, error }}>{children}</BusinessContext.Provider>;
}

export function useCurrentBusiness(): BusinessValue {
  return useContext(BusinessContext);
}
