import { Link } from "react-router";
import { captionLinks, captionParts, instagramCaption, POST_LINKS, type PostLinkId } from "@sas/core";

/** The business's own public pages a post can link to, and whether each is turned on (from /posts/links). */
export interface PostLink {
  id: PostLinkId;
  path: string | null;
  on: boolean;
}

const pageName: Record<PostLinkId, string> = {
  booking: "booking page",
  gift: "gift certificate page",
  classes: "group class page",
  join: "membership page",
};
/** Where each page is turned on. */
const settings: Record<PostLinkId, { to: string; label: string }> = {
  booking: { to: "/online-booking", label: "Online booking" },
  gift: { to: "/online-gifts", label: "Sell gift certificates online" },
  classes: { to: "/classes/setup", label: "Classes and rules" },
  join: { to: "/memberships/plans", label: "Membership plans (offer a plan online)" },
};

export const linkUrl = (l: PostLink) => (l.path ? `${window.location.origin}${l.path}` : "");

/** Which of the business's pages a web address goes to, if any. */
function ownPage(url: string, links: PostLink[]): PostLink | null {
  try {
    const u = new URL(url);
    if (u.origin !== window.location.origin) return null;
    const path = u.pathname.replace(/\/+$/, "");
    return links.find((l) => l.path && l.path === path) ?? null;
  } catch {
    return null;
  }
}

/** A caption with its web addresses as links that open in a new tab (to test them before posting). */
export function CaptionText({ caption }: { caption: string }) {
  return (
    <>
      {captionParts(caption).map((p, i) =>
        p.link ? (
          <a key={i} href={p.text} target="_blank" rel="noreferrer">
            {p.text}
            <span className="visually-hidden"> (opens in a new tab)</span>
          </a>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** Buttons that add "Book online: <link>" and the like to the caption (owner, 2026-12-17). Only pages that are on. */
export function QuickLinks({ links, onAdd }: { links: PostLink[] | null; onAdd: (line: string, label: string) => void }) {
  if (!links) return null;
  const on = POST_LINKS.map((d) => ({ d, l: links.find((x) => x.id === d.id) })).filter((x) => x.l?.on && x.l.path);
  return (
    <div className="stack" style={{ gap: "0.35rem" }}>
      <span className="legend" id="quick-links-title">
        Add a link
      </span>
      {on.length ? (
        <div className="chip-row" role="group" aria-labelledby="quick-links-title">
          {on.map(({ d, l }) => (
            <button key={d.id} type="button" className="btn btn-secondary" onClick={() => onAdd(`${d.line} ${linkUrl(l!)}`, d.label)}>
              + {d.label}
            </button>
          ))}
        </div>
      ) : (
        <p className="hint" style={{ margin: 0 }}>
          Turn on online booking, gift certificates, group classes or memberships to add their links here.
        </p>
      )}
    </div>
  );
}

/** Every link in the caption, ready to open and test, with a warning for a page that's turned off and what Instagram shows. */
export function LinkCheck({ caption, instagram, links }: { caption: string; instagram: boolean; links: PostLink[] | null }) {
  const urls = captionLinks(caption);
  if (!urls.length) return null;
  return (
    <section className="stack link-check" aria-labelledby="link-check-title">
      <h3 id="link-check-title" style={{ margin: 0 }}>
        Test your links
      </h3>
      <p className="hint" style={{ margin: 0 }}>
        Open each one to check it before you post.
      </p>
      <ul className="stack" style={{ gap: "0.5rem", margin: 0, paddingInlineStart: "1.1rem" }}>
        {urls.map((u) => {
          const page = links ? ownPage(u, links) : null;
          return (
            <li key={u}>
              <a href={u} target="_blank" rel="noreferrer">
                {u}
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
              <br />
              {page ? (
                page.on ? (
                  <span className="hint">Your {pageName[page.id]}.</span>
                ) : (
                  <span className="warning-text" style={{ display: "block" }}>
                    Your {pageName[page.id]} is turned off, so this link opens a closed page. Save this post, then turn it on in{" "}
                    <Link to={settings[page.id].to}>{settings[page.id].label}</Link>.
                  </span>
                )
              ) : (
                <span className="hint">Another website.</span>
              )}
            </li>
          );
        })}
      </ul>
      {instagram && (
        <div className="stack" style={{ gap: "0.25rem" }}>
          <p className="hint" style={{ margin: 0 }}>
            Instagram doesn&apos;t open links in captions, so there each one says &ldquo;link in bio&rdquo;. Put the link you want in your Instagram profile&apos;s bio. On Instagram it reads:
          </p>
          <p className="pre-line instagram-preview" style={{ margin: 0 }}>
            {instagramCaption(caption)}
          </p>
        </div>
      )}
    </section>
  );
}
