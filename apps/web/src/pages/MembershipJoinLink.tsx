import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { memberships } from "../lib/memberships";

type JoinLink = Awaited<ReturnType<typeof memberships.joinLink>>;

/** The Join page's address and a QR sign to print for the front desk or the window. */
export function MembershipJoinLink() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<JoinLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!business) return;
    memberships
      .joinLink(business.id)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the Join page link."));
  }, [business]);

  if (!business) return null;
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <p role="status">Loading…</p>;

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle>Join page and QR sign</PageTitle>
      <p className="no-print">
        People join online, pick a plan, sign the agreement and pay by card, which is saved for their next payments. The link is also on your business page and booking page, and a
        Memberships post in the design studio can carry a QR code to it.
      </p>
      {!data.ready && (
        <Alert kind="info">
          Before the Join page works:
          <ul>
            {data.needs.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Alert>
      )}
      {data.ready && !data.emailReady && <Alert kind="info">Set up email (More, Email and reminders) so new members get their welcome email with their membership link.</Alert>}
      {data.url && (
        <>
          <div className="row no-print">
            <a className="btn btn-secondary" href={data.path!} target="_blank" rel="noreferrer">
              Open the Join page<span className="visually-hidden"> (opens a new tab)</span>
            </a>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => navigator.clipboard?.writeText(data.url!).then(() => setCopied(true)).catch(() => setCopied(false))}
            >
              Copy link
            </button>
            <button type="button" className="btn" onClick={() => window.print()}>
              Print the sign
            </button>
          </div>
          <p role="status" className="hint no-print">
            {copied ? "Copied." : ""}
          </p>
          <section className="member-card join-sign" aria-labelledby="join-sign-title">
            <h2 id="join-sign-title">Become a member of {business.name}</h2>
            <p>Scan to join online</p>
            {/* The server makes the QR code from the Join page's address alone. */}
            {data.qrSvg && <span role="img" aria-label="QR code to the Join page" dangerouslySetInnerHTML={{ __html: data.qrSvg }} />}
            <code>{data.url.replace(/^https?:\/\//, "")}</code>
          </section>
        </>
      )}
      <p className="no-print">
        <Link to="/memberships">Back to memberships</Link>
      </p>
    </div>
  );
}
