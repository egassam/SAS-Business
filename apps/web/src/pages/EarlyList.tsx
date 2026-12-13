import { dayIn } from "../lib/dates";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { earlyList, signupsToCsv, type EarlySignup } from "../lib/earlyList";

const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/**
 * People who joined the early list on the No SAS Business website. The owner makes a
 * secret key here once and saves it on the website; then the list loads from there.
 */
export function EarlyList() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ connected: boolean; site: string; signups: EarlySignup[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!business) return;
    setError(null);
    setBusy(true);
    earlyList
      .get(business.id)
      .then((r) => {
        setData(r);
        if (r.connected) setKey(null);
      })
      .catch((e) => {
        setError(e instanceof ApiError ? e.message : "Could not load the list.");
        setData((d) => d ?? { connected: true, site: "", signups: [] });
      })
      .finally(() => setBusy(false));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;

  async function makeKey() {
    setError(null);
    try {
      setKey((await earlyList.makeKey(business!.id)).key);
      setCopied(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not make a key.");
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(key!);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function download(rows: EarlySignup[]) {
    const blob = new Blob([signupsToCsv(rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `early-list-${dayIn(new Date().toISOString())}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const q = search.trim().toLowerCase();
  const rows = (data?.signups ?? []).filter((s) => `${s.name} ${s.email} ${s.businessType}`.toLowerCase().includes(q));
  const showSetup = data && (!data.connected || key);

  return (
    <div className="stack">
      <PageTitle sub={`People who joined the early list on ${data?.site || "your website"}.`}>Early list</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!data && <p role="status">Loading…</p>}

      {showSetup && (
        <section className="card stack" aria-labelledby="early-connect-title">
          <h2 id="early-connect-title">Connect your website</h2>
          <p className="hint" style={{ margin: 0 }}>
            The list is kept on your website. A secret key lets this app read it, and nobody else. You make the key here and save it on the website once.
          </p>
          {!key ? (
            <button className="btn btn-block" type="button" onClick={makeKey}>
              Make a key
            </button>
          ) : (
            <>
              <div className="field">
                <label htmlFor="early-key">Your secret key</label>
                <input id="early-key" readOnly value={key} onFocus={(e) => e.target.select()} aria-describedby="early-key-hint" />
                <p id="early-key-hint" className="hint">
                  It's shown only now. Keep it private, like a password.
                </p>
              </div>
              <div className="row">
                <button className="btn" type="button" onClick={copy}>
                  Copy the key
                </button>
                <span role="status">{copied ? "Copied." : ""}</span>
              </div>
              <ol>
                <li>In Cloudflare, open Workers &amp; Pages, then sas-business, then Settings.</li>
                <li>Under Variables and secrets, choose Add. Type: Secret. Name: EARLY_LIST_KEY. Value: paste the key.</li>
                <li>Choose Deploy (or Save and deploy).</li>
                <li>Come back here and choose Load the list.</li>
              </ol>
              <button className="btn btn-block" type="button" onClick={load} disabled={busy}>
                {busy ? "Loading…" : "Load the list"}
              </button>
            </>
          )}
        </section>
      )}

      {data?.connected && !key && (
        <section className="stack" aria-labelledby="early-people-title">
          <h2 id="early-people-title">
            {data.signups.length} {data.signups.length === 1 ? "person" : "people"} on the list
          </h2>
          {data.signups.length > 0 && (
            <>
              <Field label="Search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
              <div className="row">
                <button className="btn" type="button" onClick={() => download(rows)}>
                  Download as a spreadsheet
                </button>
                <button className="btn btn-secondary" type="button" onClick={load} disabled={busy}>
                  {busy ? "Loading…" : "Refresh"}
                </button>
              </div>
              <p className="muted" role="status">
                {rows.length === data.signups.length ? "Newest first." : `${rows.length} of ${data.signups.length} shown.`}
              </p>
              <ul className="visit-list" aria-label="People on the early list">
                {rows.map((s) => (
                  <li key={s.email} className="card">
                    <strong>{s.name}</strong>
                    <span className="hint early-email">{s.email}</span>
                    <span className="hint">
                      {s.businessType} · joined {dateFmt.format(new Date(s.joinedAt))}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data.signups.length === 0 && !error && <p className="muted">Nobody has joined yet. Share your website to get the first sign-ups.</p>}
          <details>
            <summary>Make a new key</summary>
            <p className="hint">If the key got out, make a new one. The old key stops working once you save the new one on the website.</p>
            <button className="btn btn-secondary" type="button" onClick={makeKey}>
              Make a new key
            </button>
          </details>
        </section>
      )}
    </div>
  );
}
