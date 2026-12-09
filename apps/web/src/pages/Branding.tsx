import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { brandPalette, isHexColor, SAS_BRAND_COLOR } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { StateSetting } from "../components/BusinessRules";

const MAX_LOGO_BYTES = 500 * 1024;

/** Lets the owner make the app look like their business, while keeping it readable for everyone. */
export function Branding() {
  const { business, reload } = useCurrentBusiness();
  const [displayName, setDisplayName] = useState("");
  const [color, setColor] = useState(SAS_BRAND_COLOR);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const [colorError, setColorError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Filled in once per business: a background refresh of its details must not undo typing.
  useEffect(() => {
    if (!business) return;
    setDisplayName(business.branding.displayName);
    setColor(business.branding.brandColor ?? SAS_BRAND_COLOR);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id]);

  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");
  const valid = isHexColor(color);
  const palette = brandPalette(valid ? color : undefined);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setNameError(displayName.trim() ? undefined : "Enter the name customers know you by.");
    setColorError(valid ? undefined : "Use a color code like #1d4ed8.");
    if (!displayName.trim() || !valid) return;
    setBusy(true);
    try {
      await api(`/api/businesses/${business!.id}/branding`, { method: "PUT", body: { displayName, brandColor: color.toLowerCase() } });
      setMessage({ kind: "success", text: "Your branding was saved." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  async function uploadLogo(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setMessage(null);
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      return setMessage({ kind: "error", text: "Use a PNG, JPG or WebP image." });
    }
    if (file.size > MAX_LOGO_BYTES) return setMessage({ kind: "error", text: "The logo must be smaller than 500 KB." });
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    try {
      await api(`/api/businesses/${business!.id}/logo`, { method: "PUT", body: { dataUrl } });
      setMessage({ kind: "success", text: "Your logo was uploaded." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not upload the logo." });
    }
  }

  async function removeLogo() {
    try {
      await api(`/api/businesses/${business!.id}/logo`, { method: "DELETE" });
      setMessage({ kind: "success", text: "Your logo was removed." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove the logo." });
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="Make No SAS Business look like your business. Colors are adjusted automatically when needed so everyone can read them.">
        Branding
      </PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!canManage && <Alert kind="info">Only the owner can change branding.</Alert>}

      <StateSetting />
      <section className="card stack" aria-labelledby="logo-title">
        <h2 id="logo-title">Logo</h2>
        {business.branding.logoUrl ? (
          <img className="logo-current" src={business.branding.logoUrl} alt={`Current logo for ${business.branding.displayName}`} />
        ) : (
          <p className="muted">No logo yet. Your business name is shown instead.</p>
        )}
        {canManage && (
          <div className="row">
            <button type="button" className="btn btn-secondary" onClick={() => fileInput.current?.click()}>
              {business.branding.logoUrl ? "Replace logo" : "Upload logo"}
            </button>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden tabIndex={-1} aria-label="Logo file" onChange={uploadLogo} />
            {business.branding.logoUrl && (
              <button type="button" className="btn btn-secondary" onClick={removeLogo}>
                Remove logo
              </button>
            )}
          </div>
        )}
        <p className="hint">PNG, JPG or WebP, under 500 KB. A wide logo on a transparent background looks best.</p>
      </section>

      <form className="card stack" onSubmit={save} noValidate aria-labelledby="look-title">
        <h2 id="look-title">Name and color</h2>
        <fieldset disabled={!canManage} className="stack">
          <legend className="visually-hidden">Name and color</legend>
          <Field
            label="Name shown in the app"
            hint="For example, the name on your sign or website."
            value={displayName}
            maxLength={80}
            onChange={(e) => setDisplayName(e.target.value)}
            error={nameError}
          />
          <div className="color-row">
            <div className="field" style={{ flex: "none" }}>
              <label htmlFor="brand-color-picker">Brand color</label>
              <input id="brand-color-picker" type="color" value={valid ? color : SAS_BRAND_COLOR} onChange={(e) => setColor(e.target.value)} />
            </div>
            <Field label="Color code" hint="Six-digit code, like #1d4ed8." value={color} maxLength={7} onChange={(e) => setColor(e.target.value.trim())} error={colorError} />
          </div>
          {valid && palette.adjusted && (
            <p className="hint" role="status">
              This color is light, so buttons and links use a darker shade of it ({palette.light.primary}) to stay readable.
            </p>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => setColor(SAS_BRAND_COLOR)}>
            Use No SAS Business blue
          </button>
        </fieldset>

        <div className="stack" aria-labelledby="preview-title">
          <h3 id="preview-title">Preview (light mode)</h3>
          <div
            className="brand-preview"
            style={{
              // The preview always shows the light look, with light-theme surfaces so it stays readable in dark mode.
              ["--primary" as string]: palette.light.primary,
              ["--primary-hover" as string]: palette.light.primary,
              ["--primary-text" as string]: palette.light.onPrimary,
              ["--surface" as string]: "#f5f7fa",
              ["--border" as string]: "#9aa4b2",
              background: "#ffffff",
              color: "#111827",
            }}
          >
            <div className="brand-preview-bar">
              {business.branding.logoUrl && <img src={business.branding.logoUrl} alt="" className="business-logo" />}
              <span>{displayName || business.name}</span>
            </div>
            <div className="brand-preview-body">
              <span className="btn" aria-hidden="true">Book now</span>
              <a href="#preview-title" onClick={(e) => e.preventDefault()}>A sample link</a>
            </div>
          </div>
          <PoweredBy />
        </div>

        {canManage && (
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save branding"}
          </button>
        )}
      </form>
    </div>
  );
}
