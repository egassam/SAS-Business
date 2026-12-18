import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { POST_CHANNELS, POST_LIMITS, POST_STATUSES, addCaptionLine, captionLinks, holidaysIn, postProblem, type PostChannel, type PostStatus } from "@sas/core";
import { Alert } from "../components/Alert";
import { AiPostIdeas } from "../components/AiPostIdeas";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { CaptionText, LinkCheck, QuickLinks, type PostLink } from "../components/PostLinks";
import { PostPreview } from "../components/PostPreview";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { todayIn } from "../lib/dates";
import { designs as designsApi, type Design } from "../lib/designs";
import { designJpeg, instagramShapeOk, networksText, social, type PostPublish, type SocialNetwork, type SocialStatus } from "../lib/social";

interface Post {
  id: string;
  date: string;
  channels: PostChannel[];
  status: PostStatus;
  caption: string;
  notes: string;
  designId: string | null;
  designKind: string | null;
  /** Make the picture the link on Facebook, and the caption's link it opens (owner, 2026-12-18). */
  fbLinkCard: boolean;
  fbLinkUrl: string | null;
  publish: PostPublish | null;
}
type Draft = Omit<Post, "id" | "designKind" | "publish"> & { id: string | null };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const channelLabel = (c: string) => POST_CHANNELS.find((x) => x.id === c)?.label ?? c;
const statusLabel = (s: string) => POST_STATUSES.find((x) => x.id === s)?.label ?? s;
const dayLabel = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** The post planner: a month of posts, ideas to start from, and copy-and-paste captions. */
export function Planner() {
  const { business } = useCurrentBusiness();
  const today = todayIn(business?.timezone);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [designs, setDesigns] = useState<Design[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const [socialStatus, setSocialStatus] = useState<SocialStatus | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const formRef = useRef<HTMLHeadingElement>(null);
  const captionRef = useRef<HTMLTextAreaElement>(null);
  /** Where the cursor was in the caption (null: not yet in it, so a link goes at the end). */
  const captionSel = useRef<{ start: number; end: number } | null>(null);
  const [links, setLinks] = useState<PostLink[] | null>(null);
  const [linkNote, setLinkNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const businessId = business?.id;
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();

  const load = useCallback(() => {
    if (!businessId) return;
    api<{ posts: Post[] }>(`/api/businesses/${businessId}/posts?from=${month}-01&to=${month}-${String(last).padStart(2, "0")}`)
      .then((r) => setPosts(r.posts))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load posts." }));
  }, [businessId, month, last]);
  useEffect(load, [load]);
  useEffect(() => {
    if (businessId) designsApi.list(businessId).then((r) => setDesigns(r.designs)).catch(() => setDesigns([]));
    if (businessId) social.status(businessId).then(setSocialStatus).catch(() => setSocialStatus(null));
    if (businessId)
      api<{ links: PostLink[] }>(`/api/businesses/${businessId}/posts/links`)
        .then((r) => setLinks(r.links))
        .catch(() => setLinks([]));
  }, [businessId]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Post planner</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can use the post planner.</Alert>
      </div>
    );
  }

  const shift = (n: number) => {
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setMonth(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    setPosts(null);
    setDraft(null);
  };
  const base = `/api/businesses/${business.id}/posts`;

  async function fill() {
    setMessage(null);
    try {
      const r = await api<{ added: number; skipped: number }>(`${base}/fill`, { body: { month } });
      setMessage({ kind: "success", text: r.added ? `Added ${r.added} ideas for ${MONTHS[m - 1]}. Change or delete any of them.` : "Every idea day this month already has a post." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add ideas." });
    }
  }

  /** Adds "Book online: <link>" and the like where the cursor is, on its own line (owner, 2026-12-17). */
  function addLink(line: string, label: string) {
    if (!draft) return;
    const sel = captionSel.current ?? { start: draft.caption.length, end: draft.caption.length };
    const next = addCaptionLine(draft.caption, sel.start, sel.end, line);
    if (next.caption.length > POST_LIMITS.caption) {
      setLinkNote({ kind: "error", text: `There isn't room for the ${label.toLowerCase()} link. Shorten the caption first.` });
      return;
    }
    setDraft({ ...draft, caption: next.caption });
    captionSel.current = { start: next.cursor, end: next.cursor };
    setLinkNote({ kind: "ok", text: `Added the ${label.toLowerCase()} link.` });
    requestAnimationFrame(() => {
      const el = captionRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.cursor, next.cursor);
    });
  }

  function edit(p: Post | null) {
    captionSel.current = null;
    setLinkNote(null);
    setMessage(null);
    setDraft(
      p
        ? { id: p.id, date: p.date, channels: p.channels, status: p.status, caption: p.caption, notes: p.notes, designId: p.designId, fbLinkCard: p.fbLinkCard, fbLinkUrl: p.fbLinkUrl }
        : { id: null, date: today.startsWith(month) ? today : `${month}-01`, channels: ["instagram", "facebook"], status: "planned", caption: "", notes: "", designId: null, fbLinkCard: false, fbLinkUrl: null },
    );
    setTimeout(() => formRef.current?.focus(), 0);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const problem = postProblem(draft!);
    if (problem) return setMessage({ kind: "error", text: problem });
    const { id, ...rest } = draft!;
    // The picture's link is one of the caption's links (the first, if the chosen one was taken out).
    const urls = captionLinks(rest.caption);
    const body = { ...rest, fbLinkUrl: rest.fbLinkCard ? (urls.includes(rest.fbLinkUrl ?? "") ? rest.fbLinkUrl : (urls[0] ?? null)) : null };
    try {
      if (id) await api(`${base}/${id}`, { method: "PUT", body });
      else await api(base, { body });
      setDraft(null);
      setMessage({ kind: "success", text: "Post saved." });
      if (!draft!.date.startsWith(month)) setMonth(draft!.date.slice(0, 7));
      else load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function quick(p: Post, change: Partial<Post>, text: string) {
    try {
      await api(`${base}/${p.id}`, { method: "PUT", body: { date: p.date, channels: p.channels, status: p.status, caption: p.caption, notes: p.notes, designId: p.designId, ...change } });
      setMessage({ kind: "success", text });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function remove(p: Post) {
    try {
      await api(`${base}/${p.id}`, { method: "DELETE" });
      setConfirm(null);
      setMessage({ kind: "success", text: "Post deleted." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not delete." });
    }
  }

  async function retry(p: Post) {
    setMessage(null);
    try {
      const r = await social.retry(business!.id, p.id);
      setMessage(r.status === "published" ? { kind: "success", text: "Posted." } : { kind: "error", text: `Didn't post: ${"error" in r ? r.error : ""}` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not post. Please try again." });
    }
    load();
  }

  async function stop(p: Post) {
    try {
      await social.cancel(business!.id, p.id);
      setMessage({ kind: "success", text: "Stopped. The post stays in the planner and won't go out on its own." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not stop it." });
    }
    load();
  }

  async function copy(p: Post) {
    try {
      await navigator.clipboard.writeText(p.caption);
      setMessage({ kind: "success", text: "Caption copied. Paste it into your post." });
    } catch {
      setMessage({ kind: "error", text: "Couldn't copy. Select the caption and copy it yourself." });
    }
  }

  const holidays = new Map(holidaysIn(y, m).map((h) => [h.date, h.name]));
  const days = [...new Set((posts ?? []).map((p) => p.date))].sort();
  const counts = { idea: 0, planned: 0, posted: 0 } as Record<PostStatus, number>;
  for (const p of posts ?? []) counts[p.status]++;
  const canShare = (p: Post) => socialStatus?.account?.status === "active" && p.status !== "posted" && !p.publish;
  const designName = (id: string | null) => designs.find((d) => d.id === id)?.fields.headline || designs.find((d) => d.id === id)?.fields.person || "Design";

  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <p>
        <Link to="/marketing">
          <span aria-hidden="true">‹ </span>Marketing
        </Link>
      </p>
      <PageTitle sub="Plan what to post and when. Post straight to Facebook and Instagram, or copy each caption into TikTok or Google and mark it posted.">Post planner</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <div className="row planner-bar">
        <button type="button" className="btn btn-secondary cal-arrow" onClick={() => shift(-1)} aria-label="Previous month">
          ‹
        </button>
        <h2 className="planner-month" aria-live="polite">
          {MONTHS[m - 1]} {y}
        </h2>
        <button type="button" className="btn btn-secondary cal-arrow" onClick={() => shift(1)} aria-label="Next month">
          ›
        </button>
      </div>
      <div className="row">
        <button type="button" className="btn" onClick={() => edit(null)}>
          Add a post
        </button>
        <button type="button" className="btn btn-secondary" onClick={fill}>
          Fill {MONTHS[m - 1]} with ideas
        </button>
      </div>
      {posts && posts.length > 0 && (
        <p className="hint" style={{ margin: 0 }}>
          {counts.idea} idea{counts.idea === 1 ? "" : "s"} · {counts.planned} planned · {counts.posted} posted
        </p>
      )}

      {draft && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="post-form-title">
          <h2 id="post-form-title" ref={formRef} tabIndex={-1}>
            {draft.id ? "Change post" : "New post"}
          </h2>
          <div className="row">
            <Field label="Date" type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
            <div className="field">
              <label htmlFor="post-status">Status</label>
              <select id="post-status" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as PostStatus })}>
                {POST_STATUSES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <fieldset className="stack" style={{ gap: "0.4rem" }}>
            <legend className="legend">Where it goes</legend>
            <div className="chip-row">
              {POST_CHANNELS.map((c) => (
                <label key={c.id} className="chip choice-chip">
                  <input
                    type="checkbox"
                    checked={draft.channels.includes(c.id)}
                    onChange={(e) => setDraft({ ...draft, channels: e.target.checked ? [...draft.channels, c.id] : draft.channels.filter((x) => x !== c.id) })}
                  />
                  <span>{c.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {business && (
            <AiPostIdeas
              businessId={business.id}
              kind="caption"
              today={today}
              onUse={(idea) => {
                const before = draft.caption;
                if (idea.kind === "caption") setDraft((d) => (d ? { ...d, caption: idea.caption } : d));
                captionSel.current = null;
                return () => setDraft((d) => (d ? { ...d, caption: before } : d));
              }}
            />
          )}
          <TextArea
            label="Caption"
            hint={`What the post says (${draft.caption.length} of ${POST_LIMITS.caption.toLocaleString("en-US")} characters). No customer names or health details unless they gave written permission.`}
            rows={6}
            value={draft.caption}
            maxLength={POST_LIMITS.caption}
            ref={captionRef}
            onSelect={(e) => (captionSel.current = { start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd })}
            onChange={(e) => {
              captionSel.current = { start: e.target.selectionStart, end: e.target.selectionEnd };
              setDraft({ ...draft, caption: e.target.value });
            }}
          />
          <QuickLinks links={links} onAdd={addLink} />
          <p role="status" className={linkNote?.kind === "error" ? "error-text" : "hint"} style={{ margin: 0 }}>
            {linkNote?.text ?? ""}
          </p>
          <LinkCheck caption={draft.caption} links={links} />
          <div className="field">
            <label htmlFor="post-design">Picture (optional)</label>
            <span id="post-design-hint" className="hint">
              A design from your <Link to="/marketing/designs">design studio</Link>.
            </span>
            <select id="post-design" aria-describedby="post-design-hint" value={draft.designId ?? ""} onChange={(e) => setDraft({ ...draft, designId: e.target.value || null })}>
              <option value="">None</option>
              {designs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.fields.headline || d.fields.person || "Design"}
                </option>
              ))}
            </select>
          </div>
          {draft.channels.includes("facebook") && (
            <FacebookLinkBox draft={draft} onChange={(change) => setDraft({ ...draft, ...change })} />
          )}
          <PostPreview
            businessId={business.id}
            caption={draft.caption}
            design={designs.find((d) => d.id === draft.designId) ?? null}
            facebook={draft.channels.includes("facebook")}
            instagram={draft.channels.includes("instagram")}
            linkCard={draft.fbLinkCard && !!draft.designId && captionLinks(draft.caption).length > 0}
            pageName={socialStatus?.account?.pageName ?? business.branding.displayName}
            igUsername={socialStatus?.account?.instagram?.username ?? business.branding.displayName.toLowerCase().replace(/[^a-z0-9._]/g, "")}
            logoUrl={business.branding.logoUrl}
          />
          <Field label="Notes for yourself (optional)" value={draft.notes} maxLength={POST_LIMITS.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} autoComplete="off" />
          <div className="row">
            <button type="submit" className="btn">
              Save post
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!posts && !message && <p role="status">Loading…</p>}
      {posts && posts.length === 0 && (
        <p className="muted">
          Nothing planned for {MONTHS[m - 1]} yet. Add a post, or let the app fill the month with ideas{holidays.size ? ` (including ${[...holidays.values()].join(", ")})` : ""}.
        </p>
      )}
      {days.map((d) => (
        <section key={d} className="stack planner-day" aria-labelledby={`day-${d}`}>
          <h3 id={`day-${d}`} className="planner-day-title">
            {dayLabel(d)}
            {holidays.has(d) && <span className="badge"> {holidays.get(d)}</span>}
            {d === today && <span className="badge"> Today</span>}
          </h3>
          {posts!
            .filter((p) => p.date === d)
            .map((p) => {
              const short = p.caption.split("\n")[0]!.slice(0, 60);
              return (
                <article key={p.id} className="card stack post-card" aria-label={`${statusLabel(p.status)}: ${short}`}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span className="row" style={{ gap: "0.35rem" }}>
                      {p.channels.map((c) => (
                        <span key={c} className="badge">
                          {channelLabel(c)}
                        </span>
                      ))}
                    </span>
                    <span className={`badge${p.status === "posted" ? " badge-done" : p.status === "idea" ? " badge-idea" : ""}`}>{statusLabel(p.status)}</span>
                  </div>
                  <p className="pre-line post-caption" style={{ margin: 0 }}>
                    <CaptionText caption={p.caption} />
                  </p>
                  {p.notes && <p className="hint" style={{ margin: 0 }}>Note: {p.notes}</p>}
                  <p className="hint" style={{ margin: 0 }}>
                    {p.designId ? (
                      <Link to={`/marketing/designs/${p.designId}`}>Picture: {designName(p.designId)}</Link>
                    ) : (
                      <Link to={`/marketing/designs/new?kind=${p.designKind ?? "special"}`}>Make a picture for it</Link>
                    )}
                  </p>
                  <PublishState p={p} timezone={business.timezone} short={short} onRetry={() => retry(p)} onStop={() => stop(p)} />
                  <div className="row">
                    {canShare(p) && (
                      <button type="button" className="btn" aria-expanded={sharing === p.id} onClick={() => setSharing(sharing === p.id ? null : p.id)}>
                        Post or schedule<span className="visually-hidden">: {short}</span>
                      </button>
                    )}
                    <button type="button" className="btn btn-secondary" onClick={() => copy(p)}>
                      Copy caption<span className="visually-hidden"> for {short}</span>
                    </button>
                    {p.status !== "posted" && (
                      <button type="button" className="btn btn-secondary" onClick={() => quick(p, { status: "posted" }, "Marked as posted.")}>
                        Mark posted<span className="visually-hidden">: {short}</span>
                      </button>
                    )}
                    <button type="button" className="btn btn-secondary" onClick={() => edit(p)}>
                      Change<span className="visually-hidden"> {short}</span>
                    </button>
                    <button type="button" className="btn btn-secondary" aria-expanded={confirm === p.id} onClick={() => setConfirm(confirm === p.id ? null : p.id)}>
                      Delete<span className="visually-hidden"> {short}</span>
                    </button>
                  </div>
                  {sharing === p.id && socialStatus?.account && (
                    <PublishForm
                      post={p}
                      businessId={business.id}
                      today={today}
                      account={socialStatus.account}
                      design={designs.find((d) => d.id === p.designId) ?? null}
                      timezone={business.timezone}
                      onDone={(text, kind) => {
                        setSharing(null);
                        setMessage({ kind, text });
                        load();
                      }}
                    />
                  )}
                  {confirm === p.id && (
                    <div className="row">
                      <span>Delete this post?</span>
                      <button type="button" className="btn btn-danger" onClick={() => remove(p)}>
                        Yes, delete
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
                        Keep it
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
        </section>
      ))}
      {socialStatus?.ready && !socialStatus.account && (
        <p className="hint">
          Post straight to Facebook and Instagram: {socialStatus.isOwner ? "connect them" : "the owner connects them"} in{" "}
          <Link to="/marketing/social">Marketing, Facebook and Instagram</Link>.
        </p>
      )}
    </div>
  );
}

const whenText = (iso: string, timezone: string | undefined) =>
  new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

/** Where a post stands on Facebook and Instagram: scheduled, going out, posted or failed (with Try again). */
function PublishState({ p, timezone, short, onRetry, onStop }: { p: Post; timezone?: string; short: string; onRetry: () => void; onStop: () => void }) {
  const pub = p.publish;
  if (!pub) return null;
  const where = networksText(pub.to);
  if (pub.status === "scheduled") {
    return (
      <div className="row" style={{ alignItems: "center" }}>
        <p style={{ margin: 0 }}>
          <span className="badge">Scheduled</span> Posts to {where} {pub.at ? `on ${whenText(pub.at, timezone)}` : "soon"}.
        </p>
        <button type="button" className="btn btn-secondary" onClick={onStop}>
          Stop<span className="visually-hidden"> the scheduled post: {short}</span>
        </button>
      </div>
    );
  }
  if (pub.status === "publishing") return <p style={{ margin: 0 }}>Posting to {where} now…</p>;
  if (pub.status === "published") {
    return (
      <p className="hint" style={{ margin: 0 }}>
        Posted to {where}
        {pub.publishedAt ? ` on ${whenText(pub.publishedAt, timezone)}` : ""}.
      </p>
    );
  }
  const done = pub.to.filter((n) => (n === "facebook" ? pub.facebookDone : pub.instagramDone));
  return (
    <div className="stack" style={{ gap: "0.5rem" }}>
      <Alert kind="error">
        Didn&rsquo;t post to {networksText(pub.to.filter((n) => !done.includes(n)))}: {pub.error ?? "something went wrong."}
        {done.length > 0 && ` It did go out on ${networksText(done)}; Try again only posts where it's missing.`}
      </Alert>
      <div className="row">
        <button type="button" className="btn" onClick={onRetry}>
          Try again<span className="visually-hidden">: {short}</span>
        </button>
        <button type="button" className="btn btn-secondary" onClick={onStop}>
          Don&rsquo;t post it<span className="visually-hidden">: {short}</span>
        </button>
      </div>
    </div>
  );
}

/** Post now, or schedule a time, to Facebook, Instagram or both. The design is sent as a picture. */
function PublishForm({
  post,
  businessId,
  today,
  account,
  design,
  timezone,
  onDone,
}: {
  post: Post;
  businessId: string;
  today: string;
  account: NonNullable<SocialStatus["account"]>;
  design: Design | null;
  timezone?: string;
  onDone: (text: string, kind: "success" | "error") => void;
}) {
  const hasIg = !!account.instagram;
  const [to, setTo] = useState<SocialNetwork[]>(() => {
    const want = post.channels.filter((c): c is SocialNetwork => c === "facebook" || (c === "instagram" && hasIg && !!design));
    return want.length ? want : ["facebook"];
  });
  const [when, setWhen] = useState<"now" | "later">(post.date > today ? "later" : "now");
  const [date, setDate] = useState(post.date >= today ? post.date : today);
  const [time, setTime] = useState("09:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "Make the picture the link on Facebook" is chosen in the post form and kept with the post (owner, 2026-12-18).
  const captionUrls = captionLinks(post.caption);
  const cardUrl = post.fbLinkUrl && captionUrls.includes(post.fbLinkUrl) ? post.fbLinkUrl : (captionUrls[0] ?? "");
  const canCard = post.fbLinkCard && to.includes("facebook") && !!design && !!cardUrl;
  const id = `pub-${post.id}`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!to.length) return setError("Choose Facebook, Instagram or both.");
    if (to.includes("instagram") && !design) return setError("Instagram posts need a picture. Choose a design for this post first (Change).");
    if (when === "later" && (!date || !time)) return setError("Choose the date and time.");
    setBusy(true);
    try {
      let image: string | null = null;
      if (design) {
        const pic = await designJpeg(businessId, design);
        if (to.includes("instagram") && !instagramShapeOk(pic.width, pic.height)) {
          setBusy(false);
          return setError("Instagram needs a square picture. Choose a social post design, or post this one to Facebook only.");
        }
        image = pic.dataUrl;
      }
      let fbCard: { url: string; title: string; image: string } | null = null;
      if (canCard && design) {
        const wide = await designJpeg(businessId, design, { wide: true });
        const title = (design.fields.headline || design.fields.person || account.pageName).slice(0, 120);
        fbCard = { url: cardUrl, title, image: wide.dataUrl };
      }
      const r = await social.publish(businessId, post.id, { to, when: when === "now" ? "now" : `${date}T${time}`, image, fbCard });
      if (r.status === "published") onDone(`Posted to ${networksText(to)}.`, "success");
      else if (r.status === "scheduled") onDone(`Scheduled. It posts to ${networksText(to)} on ${whenText(r.publishAt, timezone)}.`, "success");
      else onDone(`Didn't post: ${r.error}`, "error");
    } catch (err) {
      setBusy(false);
      setError(err instanceof ApiError ? err.message : "Could not post. Please try again.");
    }
  }

  return (
    <form className="stack publish-form" onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} style={{ margin: 0 }}>
        Post to {account.pageName}
      </h4>
      {error && <Alert kind="error">{error}</Alert>}
      <fieldset className="stack" style={{ gap: "0.4rem" }}>
        <legend className="legend">Where</legend>
        <div className="chip-row">
          {(["facebook", "instagram"] as const).map((n) => (
            <label key={n} className="chip choice-chip">
              <input
                type="checkbox"
                checked={to.includes(n)}
                disabled={n === "instagram" && !hasIg}
                onChange={(e) => setTo(e.target.checked ? [...to, n] : to.filter((x) => x !== n))}
              />
              <span>{n === "facebook" ? "Facebook" : hasIg ? `Instagram @${account.instagram!.username}` : "Instagram (not linked)"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="hint" style={{ margin: 0 }}>
        {design ? "The post's picture goes with it." : "No picture: Facebook only. Instagram needs a picture (choose a design with Change)."}
      </p>
      {canCard && (
        <p className="hint" style={{ margin: 0, overflowWrap: "anywhere" }}>
          On Facebook, the picture is the link: tapping it opens {cardUrl.replace(/^https?:\/\//, "")}. (Change the post to turn this off.)
        </p>
      )}
      <fieldset className="stack" style={{ gap: "0.4rem" }}>
        <legend className="legend">When</legend>
        <label className="choice">
          <input type="radio" name={`${id}-when`} checked={when === "now"} onChange={() => setWhen("now")} />
          <span>Now</span>
        </label>
        <label className="choice">
          <input type="radio" name={`${id}-when`} checked={when === "later"} onChange={() => setWhen("later")} />
          <span>At a time I choose</span>
        </label>
      </fieldset>
      {when === "later" && (
        <div className="row">
          <Field label="Date" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
          <Field label="Time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      )}
      <button type="submit" className="btn btn-block" disabled={busy}>
        {busy ? (when === "now" ? "Posting…" : "Scheduling…") : when === "now" ? "Post now" : "Schedule post"}
      </button>
    </form>
  );
}

/** "Make the picture the link on Facebook", in the post form (owner, 2026-12-18): always there when Facebook is ticked. */
function FacebookLinkBox({ draft, onChange }: { draft: Draft; onChange: (change: Partial<Draft>) => void }) {
  const urls = captionLinks(draft.caption);
  const chosen = draft.fbLinkUrl && urls.includes(draft.fbLinkUrl) ? draft.fbLinkUrl : (urls[0] ?? "");
  const missing = [!draft.designId && "a picture", !urls.length && "a link in the caption"].filter(Boolean).join(" and ");
  return (
    <div className="stack" style={{ gap: "0.4rem" }}>
      <label className="choice">
        <input type="checkbox" checked={draft.fbLinkCard} onChange={(e) => onChange({ fbLinkCard: e.target.checked, fbLinkUrl: e.target.checked ? chosen || null : null })} aria-describedby="fb-card-hint" />
        <span>Make the picture the link on Facebook</span>
      </label>
      <p id="fb-card-hint" className="hint" style={{ margin: 0 }}>
        On Facebook, tapping the picture opens the page. Facebook shows it as a wide card, so a wide copy of the design is made for it. Instagram can&apos;t do this; it gets the picture as usual.
      </p>
      {draft.fbLinkCard && missing && (
        <p className="warning-text" style={{ margin: 0 }}>
          This needs {missing}. Until then, the post goes out as usual.
        </p>
      )}
      {draft.fbLinkCard && urls.length > 1 && (
        <div className="field">
          <label htmlFor="fb-card-url">The picture opens</label>
          <select id="fb-card-url" value={chosen} onChange={(e) => onChange({ fbLinkUrl: e.target.value })}>
            {urls.map((u) => (
              <option key={u} value={u}>
                {u.replace(/^https?:\/\//, "")}
              </option>
            ))}
          </select>
        </div>
      )}
      {draft.fbLinkCard && urls.length === 1 && (
        <p className="hint" style={{ margin: 0, overflowWrap: "anywhere" }}>
          The picture opens {urls[0]!.replace(/^https?:\/\//, "")}.
        </p>
      )}
    </div>
  );
}
