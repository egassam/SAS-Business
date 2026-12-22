import { useState } from "react";
import { ApiError } from "../lib/api";
import { MAX_PAYMENT_PHOTOS, addPaymentPhoto, removePaymentPhoto, type PaymentPhoto } from "../lib/payment-photos";

/**
 * Pictures of a payment received (a check, cash, a Zelle screen), for the business's records only.
 * A check shows an account number, so a picture is opened only when asked for.
 */
export function PaymentPhotos({ url, photos, what, canAdd, canRemove, onChange }: { url: string; photos: PaymentPhoto[]; what: string; canAdd: boolean; canRemove: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);

  async function run(work: () => Promise<unknown>, doing: string, done: string, fallback: string) {
    setBusy(true);
    setStatus({ error: false, text: doing });
    try {
      await work();
      setStatus({ error: false, text: done });
      onChange();
    } catch (err) {
      setStatus({ error: true, text: err instanceof ApiError ? err.message : fallback });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <div className="stack" style={{ gap: "0.5rem", width: "100%" }}>
      {photos.map((p, i) => {
        const label = `Picture ${i + 1} of the payment of ${what}`;
        const more = <span className="visually-hidden"> {i + 1} of the payment of {what}</span>;
        const src = `${url}/${p.id}`;
        return (
          <div key={p.id} className="stack" style={{ gap: "0.5rem" }}>
            <div className="row">
              {p.mime === "image/heic" ? (
                <a className="btn btn-secondary" href={src} target="_blank" rel="noopener">
                  Open picture{more}
                </a>
              ) : (
                <button type="button" className="btn btn-secondary" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
                  {open === p.id ? "Hide picture" : "See picture"}
                  {more}
                </button>
              )}
              {canRemove && confirm !== p.id && (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm(p.id)}>
                  Remove picture{more}
                </button>
              )}
            </div>
            {confirm === p.id && (
              <div className="row">
                <span>Remove this picture?</span>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run(() => removePaymentPhoto(url, p.id), "Removing the picture…", "Picture removed.", "The picture could not be removed.")}>
                  Yes, remove the picture
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
                  Keep it
                </button>
              </div>
            )}
            {open === p.id && (
              <a href={src} target="_blank" rel="noopener" aria-label={`${label}, open full size`} style={{ display: "block", justifySelf: "start", minWidth: "2.75rem", minHeight: "2.75rem" }}>
                <img src={src} alt={label} style={{ display: "block", maxWidth: "100%", maxHeight: "24rem", border: "1px solid var(--border)", borderRadius: "0.5rem" }} />
              </a>
            )}
          </div>
        );
      })}
      {canAdd && photos.length < MAX_PAYMENT_PHOTOS && (
        <label className="btn btn-secondary file-button" style={{ justifySelf: "start" }}>
          {photos.length ? "Add another picture" : "Add a picture"}
          <span className="visually-hidden"> of the payment of {what}</span>
          <input
            type="file"
            accept="image/*"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void run(() => addPaymentPhoto(url, file), "Adding the picture…", "Picture added.", "The picture could not be added.");
            }}
          />
        </label>
      )}
      <p role="status" className={status?.error ? "error-text" : "hint"} style={{ margin: 0 }}>
        {status?.text ?? ""}
      </p>
    </div>
  );
}
