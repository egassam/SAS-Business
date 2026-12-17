import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { social, type FinishResult, type SocialStatus } from "../lib/social";

const FINISH_TEXT: Record<FinishResult["result"], { kind: "success" | "error" | "info"; text: string }> = {
  connected: { kind: "success", text: "Connected. You can now post from the post planner." },
  choose: { kind: "info", text: "You manage more than one Facebook Page. Choose the one for this business." },
  cancelled: { kind: "info", text: "Nothing was connected. Press Connect when you're ready." },
  refused: { kind: "error", text: "Facebook didn't finish connecting. Please try again, and allow every permission it asks for." },
  no_pages: { kind: "error", text: "Facebook didn't share any Pages. Make sure you manage a Facebook Page for your business, then connect again and choose it." },
  expired: { kind: "error", text: "That took too long, or was already used. Press Connect again." },
};

/** Facebook and Instagram: the owner connects the business's own Page (and the Instagram linked to it). */
export function Social() {
  const { business } = useCurrentBusiness();
  const location = useLocation();
  const [s, setS] = useState<SocialStatus | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(() => {
    const r = (location.state as { finish?: FinishResult["result"] } | null)?.finish;
    return r ? FINISH_TEXT[r] : null;
  });
  const [pageId, setPageId] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId) return;
    social
      .status(businessId)
      .then((r) => {
        setS(r);
        if (r.choosePages?.length) setPageId((p) => p || r.choosePages![0]!.id);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, [businessId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Facebook and Instagram</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can use marketing.</Alert>
      </div>
    );
  }

  async function connect() {
    setBusy(true);
    setMessage(null);
    try {
      const { url } = await social.connect(business!.id);
      window.location.assign(url);
    } catch (err) {
      setBusy(false);
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not start. Please try again." });
    }
  }

  async function choose(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await social.choosePage(business!.id, pageId);
      setMessage({ kind: "success", text: "Connected. You can now post from the post planner." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      const r = await social.disconnect(business!.id);
      setConfirm(false);
      setMessage({
        kind: "success",
        text: `Disconnected.${r.stopped ? ` ${r.stopped} scheduled ${r.stopped === 1 ? "post was" : "posts were"} stopped; they stay in the post planner.` : ""}`,
      });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not disconnect." });
    } finally {
      setBusy(false);
    }
  }

  const a = s?.account;
  return (
    <div className="stack" style={{ maxWidth: "40rem" }}>
      <p>
        <Link to="/marketing">
          <span aria-hidden="true">‹ </span>Marketing
        </Link>
      </p>
      <PageTitle sub="Post straight from the post planner, now or at a time you choose.">Facebook and Instagram</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!s && !message && <p role="status">Loading…</p>}

      {s && !s.ready && (
        <Alert kind="info">
          Posting straight to Facebook and Instagram turns on once Meta (the company behind Facebook and Instagram) approves SAS Business. Until then, copy captions from the{" "}
          <Link to="/marketing/planner">post planner</Link> and post them yourself.
        </Alert>
      )}

      {s && a && (
        <section className="card stack" aria-labelledby="social-connected">
          <h2 id="social-connected">Connected</h2>
          <p className="social-account" style={{ margin: 0 }}>
            <strong>Facebook Page:</strong> {a.pageName}
            <br />
            <strong>Instagram:</strong> {a.instagram ? `@${a.instagram.username}` : "none linked to this Page"}
          </p>
          {a.status === "needs_login" && (
            <Alert kind="error">
              Facebook asked to sign in again, so nothing can be posted until {s.isOwner ? "you sign in again" : "the owner signs in again"}. This happens when a Facebook
              password changes or a permission is removed.
            </Alert>
          )}
          {!a.instagram && (
            <p className="hint" style={{ margin: 0 }}>
              To post to Instagram too, link your Instagram account to this Page (see the steps below), then press {s.isOwner ? "Connect again" : "Connect again (the owner)"}.
            </p>
          )}
          {s.isOwner ? (
            <div className="row">
              <button type="button" className={a.status === "needs_login" ? "btn" : "btn btn-secondary"} onClick={connect} disabled={busy || !s.ready}>
                {a.status === "needs_login" ? "Sign in again" : "Connect again"}
              </button>
              <button type="button" className="btn btn-secondary" aria-expanded={confirm} onClick={() => setConfirm(!confirm)} disabled={busy}>
                Disconnect
              </button>
            </div>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              Only the owner can connect or disconnect.
            </p>
          )}
          {confirm && (
            <div className="stack" style={{ gap: "0.5rem" }}>
              <p style={{ margin: 0 }}>Disconnect? Posts already on Facebook and Instagram stay there; scheduled posts won't go out.</p>
              <div className="row">
                <button type="button" className="btn btn-danger" onClick={disconnect} disabled={busy}>
                  Yes, disconnect
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>
                  Keep it connected
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {s?.choosePages && s.choosePages.length > 0 && (
        <form className="card stack" onSubmit={choose} aria-labelledby="social-choose">
          <h2 id="social-choose">Choose your business's Page</h2>
          <fieldset className="stack" style={{ gap: "0.4rem" }}>
            <legend className="legend">Which Facebook Page should posts go to?</legend>
            {s.choosePages.map((p) => (
              <label key={p.id} className="choice">
                <input type="radio" name="social-page" value={p.id} checked={pageId === p.id} onChange={() => setPageId(p.id)} />
                <span>
                  {p.name}
                  <span className="hint"> {p.instagram ? `(Instagram @${p.instagram})` : "(no Instagram linked)"}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <button type="submit" className="btn btn-block" disabled={busy || !pageId}>
            Use this Page
          </button>
        </form>
      )}

      {s && !a && !s.choosePages && (
        <section className="card stack" aria-labelledby="social-start">
          <h2 id="social-start">Connect your accounts</h2>
          <p style={{ margin: 0 }}>Connect once, then post from the post planner. You sign in on Facebook's own page; SAS Business never sees your password.</p>
          <h3 className="legend" style={{ margin: 0 }}>
            Before you start
          </h3>
          <ol className="stack social-steps">
            <li>
              Have a <strong>Facebook Page</strong> for your business (not your personal profile). Make one at facebook.com/pages/create if you don't have one.
            </li>
            <li>
              For Instagram: in the Instagram app, open your profile, then the menu, <strong>Account type and tools</strong>, and switch to a <strong>professional</strong>{" "}
              (Business or Creator) account.
            </li>
            <li>
              Link Instagram to your Facebook Page: on Facebook, open your Page, then <strong>Settings</strong>, <strong>Linked accounts</strong>, <strong>Instagram</strong>.
            </li>
            <li>Press Connect below, sign in to Facebook, choose your Page and allow every permission it asks for.</li>
          </ol>
          {s.isOwner ? (
            <button type="button" className="btn btn-block" onClick={connect} disabled={busy || !s.ready}>
              {busy ? "Opening Facebook…" : "Connect Facebook and Instagram"}
            </button>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              Ask the owner to connect the business's Facebook Page. Then you can post from the post planner.
            </p>
          )}
        </section>
      )}

      <p className="hint">
        Posts are public. Only put in what you write and the pictures you make: never a client's name, photo or health details, unless they gave written permission.
      </p>
    </div>
  );
}

/** Where Facebook sends the owner back after signing in: finishes connecting, then shows the result. */
export function SocialReturn() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    social
      .finish({ state: params.get("state") ?? "", code: params.get("code") ?? "", error: params.get("error") ?? "" })
      .then((r) => navigate("/marketing/social", { replace: true, state: { finish: r.result } }))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not finish connecting. Please try again."));
  }, [params, navigate]);
  return (
    <div className="stack" style={{ maxWidth: "40rem" }}>
      <PageTitle>Facebook and Instagram</PageTitle>
      {error ? (
        <>
          <Alert kind="error">{error}</Alert>
          <p>
            <Link to="/marketing/social">Back to Facebook and Instagram</Link>
          </p>
        </>
      ) : (
        <p role="status">Finishing connecting…</p>
      )}
    </div>
  );
}
