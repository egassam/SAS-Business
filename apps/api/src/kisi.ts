/**
 * Kisi (smart locks), through the business's own Kisi account and API key. Only a lock
 * id goes to Kisi when opening: never a member's name, email, phone or location.
 */
export interface KisiLock {
  id: string;
  name: string;
}

export interface KisiApi {
  /** The locks the key can open. */
  locks(apiKey: string): Promise<KisiLock[]>;
  /** Opens a lock for as long as its hardware is set to. */
  unlock(apiKey: string, lockId: string): Promise<void>;
}

export class KisiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "KisiError";
  }
}

export function kisiApi(base = "https://api.kisi.io", fetchFn: typeof fetch = fetch): KisiApi {
  async function call(apiKey: string, method: "GET" | "POST", path: string, body?: object): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers: { authorization: `KISI-LOGIN ${apiKey}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new KisiError(503, "Kisi didn't answer. Try again in a moment.");
    }
    if (res.status === 401 || res.status === 403) throw new KisiError(res.status, "Kisi didn't accept the API key. Check it in Kisi (your account, API keys) and enter it again.");
    if (res.status === 404) throw new KisiError(404, "Kisi couldn't find that door. Choose it again.");
    if (!res.ok) throw new KisiError(res.status, "Kisi couldn't do that just now. Try again in a moment.");
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  return {
    async locks(apiKey) {
      const out = await call(apiKey, "GET", "/locks?limit=100");
      const list = Array.isArray(out) ? out : Array.isArray((out as { data?: unknown })?.data) ? (out as { data: unknown[] }).data : [];
      return list
        .map((l) => l as { id?: unknown; name?: unknown })
        .filter((l) => l.id !== undefined && l.id !== null)
        .map((l) => ({ id: String(l.id), name: typeof l.name === "string" && l.name ? l.name : `Door ${String(l.id)}` }));
    },
    async unlock(apiKey, lockId) {
      await call(apiKey, "POST", `/locks/${encodeURIComponent(lockId)}/unlock`, {});
    },
  };
}
