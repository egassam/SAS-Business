import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { STOCK_CATEGORIES, STOCK_PHOTOS } from "@sas/core";
import { ApiError } from "../lib/api";
import { forgetPhoto, photos, photoUrl, preparePhoto, type MyPhoto } from "../lib/designs";

const dateText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/**
 * Choose the design's photo: the business's own (a library they add to and remove from) or one of the
 * built-in free photos, by category (owner, 2026-12-18).
 */
export function PhotoPicker({ businessId, value, onChange }: { businessId: string; value: string | null; onChange: (ref: string | null) => void }) {
  const [mine, setMine] = useState<MyPhoto[] | null>(null);
  const [limit, setLimit] = useState(200);
  const [show, setShow] = useState<string>(() => (value?.startsWith("mine:") ? "mine" : (STOCK_PHOTOS.find((p) => `stock:${p.id}` === value)?.category ?? "spa")));
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () =>
    photos
      .list(businessId)
      .then((r) => {
        setMine(r.photos);
        setLimit(r.limit);
      })
      .catch(() => setMine([]));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  async function add(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setStatus({ kind: "ok", text: "Adding the photo…" });
    try {
      const body = await preparePhoto(file);
      const r = await photos.add(businessId, body);
      await load();
      onChange(`mine:${r.id}`);
      setStatus({ kind: "ok", text: "Photo added and chosen for this design." });
    } catch (err) {
      setStatus({ kind: "error", text: err instanceof ApiError || err instanceof Error ? err.message : "Could not add the photo." });
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setConfirm(null);
    try {
      await photos.remove(businessId, id);
      forgetPhoto(photoUrl(businessId, `mine:${id}`)!);
      if (value === `mine:${id}`) onChange(null);
      await load();
      setStatus({ kind: "ok", text: "Photo removed." });
    } catch (err) {
      setStatus({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove the photo." });
    }
  }

  const stock = STOCK_PHOTOS.filter((p) => p.category === show);
  return (
    <fieldset className="stack photo-picker" style={{ gap: "0.6rem" }}>
      <legend className="legend">Photo</legend>
      <div className="field">
        <label htmlFor="photo-show">Show</label>
        <select id="photo-show" value={show} onChange={(e) => setShow(e.target.value)}>
          <option value="mine">Your photos{mine ? ` (${mine.length})` : ""}</option>
          {STOCK_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              Free photos: {c.label}
            </option>
          ))}
        </select>
      </div>

      {show === "mine" && (
        <div className="stack" style={{ gap: "0.4rem" }}>
          <div className="row">
            <button type="button" className="btn btn-secondary" disabled={busy || (mine?.length ?? 0) >= limit} onClick={() => fileRef.current?.click()}>
              Add a photo
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="visually-hidden" tabIndex={-1} aria-hidden="true" onChange={add} />
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Your logo-free photos of your space, products or yourself. Don&apos;t use photos of clients unless they gave written permission. Photos are kept private
            and encrypted until you post a design.
          </p>
          {mine && !mine.length && <p className="hint">No photos yet.</p>}
        </div>
      )}

      <p role="status" className={status?.kind === "error" ? "error-text" : "hint"} style={{ margin: 0 }}>
        {status?.text ?? ""}
      </p>

      <ul className="photo-grid" aria-label={show === "mine" ? "Your photos" : `Free photos: ${STOCK_CATEGORIES.find((c) => c.id === show)?.label ?? ""}`}>
        {show === "mine"
          ? (mine ?? []).map((p, i) => {
              const ref = `mine:${p.id}`;
              const alt = `Your photo ${i + 1}, added ${dateText(p.createdAt)}`;
              return (
                <li key={p.id} className="stack" style={{ gap: "0.3rem" }}>
                  <label className="photo-tile">
                    <input type="radio" name="design-photo" checked={value === ref} onChange={() => onChange(ref)} />
                    <img src={photoUrl(businessId, ref, true)!} alt={alt} loading="lazy" />
                  </label>
                  {confirm === p.id ? (
                    <span className="row" style={{ gap: "0.3rem" }}>
                      <button type="button" className="btn btn-danger" onClick={() => remove(p.id)}>
                        Yes, remove
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="btn btn-secondary" aria-label={`Remove ${alt}`} onClick={() => setConfirm(p.id)}>
                      Remove
                    </button>
                  )}
                </li>
              );
            })
          : stock.map((p) => {
              const ref = `stock:${p.id}`;
              return (
                <li key={p.id}>
                  <label className="photo-tile">
                    <input type="radio" name="design-photo" checked={value === ref} onChange={() => onChange(ref)} />
                    <img src={photoUrl(businessId, ref, true)!} alt={p.alt} loading="lazy" />
                  </label>
                </li>
              );
            })}
      </ul>
    </fieldset>
  );
}
