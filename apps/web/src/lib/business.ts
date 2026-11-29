import { useEffect, useState } from "react";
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

/** The business the person is working in (they can belong to several). */
export function useCurrentBusiness(): { business: BusinessDetail | null; reload: () => void; error: string | null } {
  const { me } = useSession();
  const [business, setBusiness] = useState<BusinessDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  let stored: string | null = null;
  try {
    stored = localStorage.getItem(KEY);
  } catch {
    stored = null;
  }
  const id = me?.businesses.find((b) => b.id === stored)?.id ?? me?.businesses[0]?.id ?? null;

  useEffect(() => {
    if (!id) return;
    api<BusinessDetail>(`/api/businesses/${id}`)
      .then((b) => {
        setBusiness(b);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [id, version]);

  return { business: id ? business : null, reload: () => setVersion((v) => v + 1), error };
}
