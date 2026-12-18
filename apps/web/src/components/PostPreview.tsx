import { useEffect, useState } from "react";
import { instagramCaption } from "@sas/core";
import type { Design } from "../lib/designs";
import { designJpeg } from "../lib/social";
import { CaptionText } from "./PostLinks";

/**
 * What the post will look like on Facebook and Instagram, as it's planned (owner, 2026-12-18). Side by side on a wide
 * screen; on a phone, a switch between the two. About how it will look: each network draws its own frame.
 */
export function PostPreview({
  businessId,
  caption,
  design,
  facebook,
  instagram,
  linkCard,
  pageName,
  igUsername,
  logoUrl,
}: {
  businessId: string;
  caption: string;
  design: Design | null;
  facebook: boolean;
  instagram: boolean;
  /** Make the picture the link on Facebook (and it can be: there's a picture and a link). */
  linkCard: boolean;
  pageName: string;
  igUsername: string;
  logoUrl: string | null;
}) {
  const [square, setSquare] = useState<string | null>(null);
  const [wide, setWide] = useState<string | null>(null);
  const [show, setShow] = useState<"facebook" | "instagram">("facebook");
  const key = design ? `${design.id}:${design.updatedAt}` : "";

  useEffect(() => {
    setSquare(null);
    if (!design) return;
    let live = true;
    designJpeg(businessId, design)
      .then((r) => live && setSquare(r.dataUrl))
      .catch(() => live && setSquare(null));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, key]);
  useEffect(() => {
    setWide(null);
    if (!design || !linkCard) return;
    let live = true;
    designJpeg(businessId, design, { wide: true })
      .then((r) => live && setWide(r.dataUrl))
      .catch(() => live && setWide(null));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, key, linkCard]);

  if (!facebook && !instagram) return null;
  const both = facebook && instagram;
  const current = both ? show : facebook ? "facebook" : "instagram";
  const title = design ? design.fields.headline || design.fields.person || pageName : pageName;
  const alt = `Your design: ${title}`;
  const avatar = logoUrl ? <img className="sp-avatar" src={logoUrl} alt="" /> : <span className="sp-avatar" aria-hidden="true">{pageName.charAt(0)}</span>;

  return (
    <section className="stack post-preview" data-show={current} aria-labelledby="post-preview-title">
      <h3 id="post-preview-title" style={{ margin: 0 }}>
        What it will look like
      </h3>
      <p className="hint" style={{ margin: 0 }}>
        About how it will look. Facebook and Instagram show long captions with &ldquo;See more&rdquo;.
      </p>
      {both && (
        <fieldset className="sp-switch">
          <legend className="visually-hidden">Preview</legend>
          <div className="chip-row">
            {(["facebook", "instagram"] as const).map((n) => (
              <label key={n} className="chip choice-chip">
                <input type="radio" name="post-preview-show" checked={show === n} onChange={() => setShow(n)} />
                <span>{n === "facebook" ? "Facebook" : "Instagram"}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="sp-pair">
        {facebook && (
          <article className="sp-card sp-facebook" aria-label="Facebook preview">
            <header className="sp-head">
              {avatar}
              <span>
                <strong>{pageName}</strong>
                <span className="sp-meta">Just now · Public</span>
              </span>
            </header>
            {caption.trim() && (
              <p className="sp-caption pre-line">
                <CaptionText caption={caption} />
              </p>
            )}
            {design && linkCard ? (
              <div className="sp-linkcard">
                {wide ? <img src={wide} alt={alt} /> : <div className="sp-loading">Drawing the picture…</div>}
                <div className="sp-linkcard-text">
                  <span className="sp-meta">{window.location.host.toUpperCase()}</span>
                  <strong>{title}</strong>
                  <span className="sp-meta">Tapping the picture opens the page.</span>
                </div>
              </div>
            ) : design ? (
              square ? <img className="sp-photo" src={square} alt={alt} /> : <div className="sp-loading">Drawing the picture…</div>
            ) : null}
            <footer className="sp-actions" aria-hidden="true">
              <span>Like</span>
              <span>Comment</span>
              <span>Share</span>
            </footer>
          </article>
        )}
        {instagram && (
          <article className="sp-card sp-instagram" aria-label="Instagram preview">
            <header className="sp-head">
              {avatar}
              <strong>{igUsername}</strong>
            </header>
            {design ? (
              square ? <img className="sp-photo" src={square} alt={alt} /> : <div className="sp-loading">Drawing the picture…</div>
            ) : (
              <div className="sp-loading">Instagram needs a picture. Choose one above.</div>
            )}
            <footer className="sp-actions" aria-hidden="true">
              <span>♡</span>
              <span>💬</span>
              <span>➤</span>
            </footer>
            {caption.trim() && (
              <p className="sp-caption pre-line">
                <strong>{igUsername}</strong> {instagramCaption(caption)}
              </p>
            )}
          </article>
        )}
      </div>
    </section>
  );
}
