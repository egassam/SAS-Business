import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import {
  DESIGN_FIELD_LIMITS,
  DESIGN_FONTS,
  DESIGN_FORMATS,
  DESIGN_KINDS,
  DESIGN_LAYOUTS,
  DESIGN_THEMES,
  POST_LINKS,
  designAltText,
  designLayout,
  designFieldsProblem,
  designFormat,
  designIdeas,
  designKind,
  type DesignFields,
} from "@sas/core";
import { AiPostIdeas } from "../components/AiPostIdeas";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { PhotoPicker } from "../components/PhotoPicker";
import { linkUrl, type PostLink } from "../components/PostLinks";
import { TextArea } from "../components/TextArea";
import { ApiError, api as request } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { todayIn } from "../lib/dates";
import { designs as api, loadImage, loadPhoto, logoColors, renderDesign, type MarketingProfile } from "../lib/designs";
import { ensureFont } from "../lib/fonts";

const EMPTY: DesignFields = {
  headline: "",
  body: "",
  badge: "",
  cta: "",
  contact: "",
  person: "",
  title: "",
  qr: false,
  qrUrl: "",
  address: false,
  layout: "classic",
  font: "classic",
  photo: null,
  photoY: "center",
};
/** The family a font style's sample is shown in. */
const sampleFont = (id: string) => {
  const f = DESIGN_FONTS.find((x) => x.id === id)!;
  return f.head ? `"${f.head}", serif` : undefined;
};

/** Make or change a design, see it as you go, then save, download or print it. */
export function DesignEditor() {
  const { designId } = useParams();
  return <DesignPage key={designId ?? "new"} />;
}

function DesignPage() {
  const { business } = useCurrentBusiness();
  const { designId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [profile, setProfile] = useState<MarketingProfile | null>(null);
  const [logo, setLogo] = useState<HTMLImageElement | null>(null);
  const [kind, setKind] = useState(params.get("kind") ?? "special");
  const [format, setFormat] = useState<string>(designKind(params.get("kind") ?? "special").format);
  const [theme, setTheme] = useState("brand");
  const [f, setF] = useState<DesignFields>(EMPTY);
  const [ideaIndex, setIdeaIndex] = useState(0);
  const [qrRows, setQrRows] = useState<string[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(
    (location.state as { saved?: boolean } | null)?.saved ? { kind: "success", text: "Saved. Find it any time under Your designs." } : null,
  );
  const [savedId, setSavedId] = useState<string | null>(designId ?? null);
  const [png, setPng] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // The boxes show only once the design (or its starting words) has loaded, so nothing typed is ever replaced.
  const [ready, setReady] = useState(false);
  const [photoImg, setPhotoImg] = useState<HTMLImageElement | null>(null);
  const [fontReady, setFontReady] = useState(0);
  const [links, setLinks] = useState<PostLink[]>([]);
  const [linkChoice, setLinkChoice] = useState<string>("other");
  const canvas = useRef<HTMLCanvasElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const businessId = business?.id;

  // Load the business details, then the saved design or the first idea for the chosen kind.
  useEffect(() => {
    if (!businessId) return;
    Promise.all([
      api.profile(businessId),
      designId ? api.get(businessId, designId) : null,
      request<{ links: PostLink[] }>(`/api/businesses/${businessId}/posts/links`).then((r) => r.links).catch(() => [] as PostLink[]),
    ])
      .then(async ([p, d, pageLinks]) => {
        setLinks(pageLinks);
        setProfile(p);
        setLogo(await loadImage(p.logoUrl));
        const k0 = params.get("kind") ?? "special";
        // A membership post points to the Join page (when plans are offered online); everything else to booking.
        const joinUrl = p.joinPath ? `${window.location.origin}${p.joinPath}` : "";
        const booking = k0 === "memberships" && joinUrl ? joinUrl : p.bookingPath ? `${window.location.origin}${p.bookingPath}` : "";
        const pageFor = (url: string) => pageLinks.find((l) => l.on && l.path && linkUrl(l) === url.trim())?.id ?? "other";
        if (d) {
          setKind(d.kind);
          setFormat(d.format);
          setTheme(d.theme);
          setF({ ...EMPTY, ...d.fields });
          setLinkChoice(pageFor(d.fields.qrUrl ?? ""));
        } else {
          const k = params.get("kind") ?? "special";
          const idea = designIdeas(k, p.templateId, p.name)[0]!;
          const contact = [p.phone, booking ? booking.replace(/^https?:\/\//, "") : ""].filter(Boolean).join("  ·  ");
          // A gift certificate design points to the gift page when it's on.
          const gift = pageLinks.find((l) => l.id === "gift" && l.on && l.path);
          const target = k === "gift-certificates" && gift ? linkUrl(gift) : booking;
          setF({ ...EMPTY, ...idea, contact, qr: (k === "business-card" || (k === "memberships" && Boolean(joinUrl))) && Boolean(target), qrUrl: target, ...(k === "business-card" ? { headline: "", body: "", badge: "" } : {}) });
          setLinkChoice(pageFor(target));
        }
        setReady(true);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the design studio." }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, designId]);

  // The QR code's squares, when there is a QR code.
  useEffect(() => {
    if (!businessId || !f.qr || !/^https?:\/\/\S+$/i.test(f.qrUrl.trim())) return setQrRows(null);
    const t = setTimeout(() => {
      api.qr(businessId, f.qrUrl.trim()).then((r) => setQrRows(r.rows)).catch(() => setQrRows(null));
    }, 300);
    return () => clearTimeout(t);
  }, [businessId, f.qr, f.qrUrl]);

  // The photo (photo layouts) and the font style's files, then draw again.
  const needsPhoto = designLayout(f.layout).photo;
  useEffect(() => {
    if (!businessId || !needsPhoto || !f.photo) return setPhotoImg(null);
    let live = true;
    loadPhoto(businessId, f.photo).then((img) => live && setPhotoImg(img));
    return () => {
      live = false;
    };
  }, [businessId, needsPhoto, f.photo]);
  useEffect(() => {
    let live = true;
    ensureFont(f.font).then(() => live && setFontReady((n) => n + 1));
    return () => {
      live = false;
    };
  }, [f.font]);
  const logoSwatches = useMemo(() => (logo ? logoColors(logo) : []), [logo]);

  const name = profile?.name ?? business?.branding.displayName ?? "";
  // Draw the preview whenever anything changes.
  useEffect(() => {
    if (!canvas.current || !profile || !ready) return;
    renderDesign(canvas.current, { format, theme, fields: f, business: name, brandColor: profile.brandColor, logo, qr: f.qr ? qrRows : null, photo: photoImg });
    setPng(null);
  }, [format, theme, f, name, profile, logo, qrRows, ready, photoImg, fontReady]);

  const ideas = useMemo(() => (profile ? designIdeas(kind, profile.templateId, profile.name) : []), [kind, profile]);
  const alt = designAltText(name, f);
  const fmt = designFormat(format);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Design studio</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can use the design studio.</Alert>
      </div>
    );
  }

  const set = (change: Partial<DesignFields>) => setF((x) => ({ ...x, ...change }));
  const isCard = format === "card";
  function show(kind: "success" | "error", text: string) {
    setMessage({ kind, text });
    setTimeout(() => messageRef.current?.focus(), 0);
  }
  function chooseKind(k: string) {
    setKind(k);
    setFormat(designKind(k).format);
    setIdeaIndex(0);
    if (profile) {
      const idea = designIdeas(k, profile.templateId, profile.name)[0]!;
      set(k === "business-card" ? { headline: "", body: "", badge: "", cta: idea.cta } : idea);
    }
  }
  function nextIdea() {
    const i = (ideaIndex + 1) % ideas.length;
    setIdeaIndex(i);
    set(ideas[i]!);
  }

  async function save() {
    const problem = designFieldsProblem(f);
    if (problem) return show("error", problem);
    const body = { kind, format, theme, fields: f };
    try {
      if (savedId) {
        await api.update(business!.id, savedId, body);
        show("success", "Saved.");
      } else {
        const r = await api.create(business!.id, body);
        setSavedId(r.id);
        navigate(`/marketing/designs/${r.id}`, { replace: true, state: { saved: true } });
      }
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Could not save.");
    }
  }

  function download() {
    canvas.current?.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(f.headline || f.person || designKind(kind).label).replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "design"}-${format}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, "image/png");
  }

  function print() {
    if (!canvas.current) return;
    setPng(canvas.current.toDataURL("image/png"));
    setTimeout(() => window.print(), 100);
  }

  async function copyAlt() {
    try {
      await navigator.clipboard.writeText(alt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="stack">
      <div className="no-print stack">
        <p>
          <Link to="/marketing/designs">
            <span aria-hidden="true">‹ </span>Design studio
          </Link>
        </p>
        <PageTitle sub="Change the words and colors; the picture updates as you go.">{designKind(kind).label}</PageTitle>
        <div ref={messageRef} tabIndex={-1}>
          {message && <Alert kind={message.kind}>{message.text}</Alert>}
        </div>
      </div>

      {!ready && !message && <p role="status">Loading…</p>}
      {ready && (
      <div className="design-studio no-print">
        <div className="stack design-controls">
          <section className="card stack" aria-labelledby="design-what">
            <h2 id="design-what">What and where</h2>
            <div className="field">
              <label htmlFor="design-kind">What it's for</label>
              <select id="design-kind" value={kind} onChange={(e) => chooseKind(e.target.value)}>
                {DESIGN_KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="design-format">Size</label>
              <select id="design-format" value={format} onChange={(e) => setFormat(e.target.value)}>
                {DESIGN_FORMATS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </div>
            {!isCard && (
              <fieldset className="stack" style={{ gap: "0.4rem" }}>
                <legend className="legend">Layout</legend>
                {DESIGN_LAYOUTS.map((l) => (
                  <label key={l.id} className="choice">
                    <input type="radio" name="design-layout" value={l.id} checked={(f.layout ?? "classic") === l.id} onChange={() => set({ layout: l.id, ...(l.photo && !f.photo ? { photo: "stock:hot-stones" } : {}) })} />
                    <span>
                      {l.label}
                      <span className="hint" style={{ display: "block" }}>
                        {l.hint}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            <fieldset className="stack" style={{ gap: "0.5rem" }}>
              <legend className="legend">Font style</legend>
              <div className="chip-row">
                {DESIGN_FONTS.map((x) => (
                  <label key={x.id} className="chip choice-chip">
                    <input type="radio" name="design-font" value={x.id} checked={(f.font ?? "classic") === x.id} onChange={() => set({ font: x.id })} />
                    <span style={{ fontFamily: sampleFont(x.id) }}>{x.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="stack" style={{ gap: "0.5rem" }}>
              <legend className="legend">Colors</legend>
              <div className="chip-row">
                {DESIGN_THEMES.map((t) => (
                  <label key={t.id} className="chip choice-chip">
                    <input type="radio" name="design-theme" value={t.id} checked={theme === t.id} onChange={() => setTheme(t.id)} />
                    <span>{t.label}</span>
                  </label>
                ))}
              </div>
              {theme === "custom" && (
                <div className="field">
                  <label htmlFor="design-color">Your color</label>
                  <input id="design-color" type="color" className="color-input" value={f.color ?? profile?.brandColor ?? "#1d4ed8"} onChange={(e) => set({ color: e.target.value })} />
                </div>
              )}
              {logoSwatches.length > 0 && (
                <div className="stack" style={{ gap: "0.3rem" }}>
                  <span className="hint" id="logo-colors-title">
                    Colors from your logo
                  </span>
                  <div className="chip-row" role="group" aria-labelledby="logo-colors-title">
                    {logoSwatches.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className="swatch"
                        style={{ background: hex }}
                        aria-label={`Use ${hex} from your logo`}
                        aria-pressed={theme === "custom" && f.color === hex}
                        onClick={() => {
                          setTheme("custom");
                          set({ color: hex });
                        }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </fieldset>
          </section>

          {!isCard && needsPhoto && business && (
            <section className="card stack" aria-labelledby="design-photo-title">
              <h2 id="design-photo-title">Photo</h2>
              <PhotoPicker businessId={business.id} value={f.photo ?? null} onChange={(ref) => set({ photo: ref })} />
              <div className="field">
                <label htmlFor="design-photo-y">Part of the photo to keep</label>
                <select id="design-photo-y" value={f.photoY ?? "center"} onChange={(e) => set({ photoY: e.target.value as DesignFields["photoY"] })}>
                  <option value="top">Top</option>
                  <option value="center">Middle</option>
                  <option value="bottom">Bottom</option>
                </select>
              </div>
              {!f.photo && <p className="hint">Choose a photo. Until then, the design shows your colors.</p>}
            </section>
          )}

          <section className="card stack" aria-labelledby="design-words">
            <h2 id="design-words">Words</h2>
            {!isCard && ideas.length > 1 && (
              <div className="row">
                <button type="button" className="btn btn-secondary" onClick={nextIdea}>
                  Try another idea
                </button>
                <span className="hint">
                  Idea {ideaIndex + 1} of {ideas.length}
                </span>
              </div>
            )}
            {isCard ? (
              <>
                <Field label="Your name" value={f.person} maxLength={DESIGN_FIELD_LIMITS.person} onChange={(e) => set({ person: e.target.value })} autoComplete="off" />
                <Field label="Title (optional)" hint="For example: Licensed massage therapist" value={f.title} maxLength={DESIGN_FIELD_LIMITS.title} onChange={(e) => set({ title: e.target.value })} autoComplete="off" />
              </>
            ) : (
              <>
                {businessId && (
                  <AiPostIdeas
                    businessId={businessId}
                    kind="design"
                    today={todayIn(business?.timezone)}
                    designLabel={designKind(kind).label}
                    onUse={(idea) => {
                      const before = { headline: f.headline, badge: f.badge, body: f.body, cta: f.cta };
                      if (idea.kind === "design") set(idea.words);
                      return () => set(before);
                    }}
                  />
                )}
                <Field label="Headline" value={f.headline} maxLength={DESIGN_FIELD_LIMITS.headline} onChange={(e) => set({ headline: e.target.value })} autoComplete="off" />
                <Field label="Badge (optional)" hint="A short highlight, like 20% off." value={f.badge} maxLength={DESIGN_FIELD_LIMITS.badge} onChange={(e) => set({ badge: e.target.value })} autoComplete="off" />
                <TextArea label="Message (optional)" rows={3} value={f.body} maxLength={DESIGN_FIELD_LIMITS.body} onChange={(e) => set({ body: e.target.value })} />
              </>
            )}
            <Field label={isCard ? "QR code caption (optional)" : "Button (optional)"} hint={isCard ? "Under the QR code, like Scan to book." : "What to do next, like Book online."} value={f.cta} maxLength={DESIGN_FIELD_LIMITS.cta} onChange={(e) => set({ cta: e.target.value })} autoComplete="off" />
            <TextArea label={isCard ? "Phone, email, website (one per line)" : "Contact line (optional)"} rows={isCard ? 3 : 2} value={isCard ? f.contact.replace(/ {2}· {2}/g, "\n") : f.contact} maxLength={DESIGN_FIELD_LIMITS.contact} onChange={(e) => set({ contact: e.target.value })} />
            <fieldset className="stack" style={{ gap: "0.4rem" }}>
              <legend className="legend">Show on the design</legend>
              <div className="chip-row">
                {(
                  [
                    ["none", "Nothing", false, false],
                    ["address", "Web address", true, false],
                    ["qr", "QR code", false, true],
                    ["both", "Both", true, true],
                  ] as const
                ).map(([id, label, address, qr]) => (
                  <label key={id} className="chip choice-chip">
                    <input type="radio" name="design-show" checked={!!f.address === address && f.qr === qr} onChange={() => set({ address, qr })} />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <p className="hint" style={{ margin: 0 }}>
                Pictures on Facebook and Instagram can&apos;t be tapped. The web address can be typed and the QR code scanned from another screen or a printed copy.
              </p>
            </fieldset>
            {(f.qr || f.address) && (
              <>
                <div className="field">
                  <label htmlFor="design-link">Goes to</label>
                  <select
                    id="design-link"
                    value={linkChoice}
                    onChange={(e) => {
                      const v = e.target.value;
                      setLinkChoice(v);
                      const l = links.find((x) => x.id === v);
                      if (l) set({ qrUrl: linkUrl(l) });
                    }}
                  >
                    {POST_LINKS.map((d) => {
                      const l = links.find((x) => x.id === d.id);
                      return l?.on && l.path ? (
                        <option key={d.id} value={d.id}>
                          {d.label}
                        </option>
                      ) : null;
                    })}
                    <option value="other">Another web address</option>
                  </select>
                </div>
                {linkChoice === "other" && (
                  <Field
                    label="Other web address"
                    hint="Your website or another page, starting with https://."
                    type="url"
                    value={f.qrUrl}
                    maxLength={DESIGN_FIELD_LIMITS.qrUrl}
                    onChange={(e) => set({ qrUrl: e.target.value })}
                    autoComplete="off"
                  />
                )}
              </>
            )}
            <p className="hint">Don't put customer names, photos or health details on a design unless they gave written permission.</p>
          </section>
        </div>

        <section className="stack design-preview-col" aria-labelledby="design-preview">
          <h2 id="design-preview">Preview</h2>
          <figure className="design-preview" style={{ aspectRatio: `${fmt.width} / ${fmt.height}`, width: `min(100%, calc(65vh * ${(fmt.width / fmt.height).toFixed(3)}))` }}>
            <canvas ref={canvas} role="img" aria-label={`Preview: ${alt}`} />
          </figure>
          <div className="row">
            <button type="button" className="btn" onClick={save}>
              {savedId ? "Save changes" : "Save design"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={download}>
              Download image
            </button>
            {fmt.print && (
              <button type="button" className="btn btn-secondary" onClick={print}>
                {isCard ? "Print 10 cards" : "Print"}
              </button>
            )}
          </div>
          <div className="stack" style={{ gap: "0.5rem" }}>
            <TextArea label="Image description" hint="Paste this as the alt text when you post, so people using screen readers know what it says." rows={3} value={alt} readOnly />
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={copyAlt}>
                Copy description
              </button>
              <span role="status">{copied ? "Copied." : ""}</span>
            </div>
          </div>
        </section>
      </div>

      )}

      {png && (
        <div className={`design-print ${isCard ? "is-cards" : "is-flyer"}`} aria-hidden="true">
          {isCard ? Array.from({ length: 10 }, (_, i) => <img key={i} src={png} alt="" />) : <img src={png} alt="" />}
        </div>
      )}
    </div>
  );
}
