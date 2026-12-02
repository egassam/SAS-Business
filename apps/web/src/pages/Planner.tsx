import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { POST_CHANNELS, POST_LIMITS, POST_STATUSES, holidaysIn, postProblem, type PostChannel, type PostStatus } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { todayIn } from "../lib/dates";
import { designs as designsApi, type Design } from "../lib/designs";

interface Post {
  id: string;
  date: string;
  channels: PostChannel[];
  status: PostStatus;
  caption: string;
  notes: string;
  designId: string | null;
  designKind: string | null;
}
type Draft = Omit<Post, "id" | "designKind"> & { id: string | null };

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
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const formRef = useRef<HTMLHeadingElement>(null);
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

  function edit(p: Post | null) {
    setMessage(null);
    setDraft(p ? { ...p } : { id: null, date: today.startsWith(month) ? today : `${month}-01`, channels: ["instagram", "facebook"], status: "planned", caption: "", notes: "", designId: null });
    setTimeout(() => formRef.current?.focus(), 0);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const problem = postProblem(draft!);
    if (problem) return setMessage({ kind: "error", text: problem });
    const { id, ...body } = draft!;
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
  const designName = (id: string | null) => designs.find((d) => d.id === id)?.fields.headline || designs.find((d) => d.id === id)?.fields.person || "Design";

  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <p>
        <Link to="/marketing">
          <span aria-hidden="true">‹ </span>Marketing
        </Link>
      </p>
      <PageTitle sub="Plan what to post and when. Copy each caption into Instagram, Facebook, TikTok or Google, then mark it posted.">Post planner</PageTitle>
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
          <TextArea
            label="Caption"
            hint={`What the post says (${draft.caption.length} of ${POST_LIMITS.caption.toLocaleString("en-US")} characters). No customer names or health details unless they gave written permission.`}
            rows={6}
            value={draft.caption}
            maxLength={POST_LIMITS.caption}
            onChange={(e) => setDraft({ ...draft, caption: e.target.value })}
          />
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
                    {p.caption}
                  </p>
                  {p.notes && <p className="hint" style={{ margin: 0 }}>Note: {p.notes}</p>}
                  <p className="hint" style={{ margin: 0 }}>
                    {p.designId ? (
                      <Link to={`/marketing/designs/${p.designId}`}>Picture: {designName(p.designId)}</Link>
                    ) : (
                      <Link to={`/marketing/designs/new?kind=${p.designKind ?? "special"}`}>Make a picture for it</Link>
                    )}
                  </p>
                  <div className="row">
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
      <p className="hint">The app doesn't post for you yet; connecting your social accounts and an AI writer can come later.</p>
    </div>
  );
}
