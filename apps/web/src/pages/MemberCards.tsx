import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { memberships } from "../lib/memberships";

/** Member cards to print, or to show on a phone: each person's name and check-in code as a QR code. */
export function MemberCards() {
  const { business } = useCurrentBusiness();
  const { accountId = "" } = useParams();
  const [data, setData] = useState<{ business: string; cards: Array<{ memberId: string; name: string; code: string; qrSvg: string }> } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    memberships
      .cards(business.id, accountId)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the cards."));
  }, [business, accountId]);

  if (!business) return null;
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <p role="status">Loading…</p>;

  return (
    <div className="stack">
      <PageTitle>Member cards</PageTitle>
      <p className="hint no-print">Print them, or let the member take a photo of theirs. The code at the desk is scanned or typed to check in. Keep it private, like a key.</p>
      <div className="row no-print">
        <button type="button" className="btn" onClick={() => window.print()}>
          Print
        </button>
        <Link className="btn btn-secondary" to={`/memberships/${accountId}`}>
          Back to the membership
        </Link>
      </div>
      <ul className="member-cards plain-list" aria-label="Member cards">
        {data.cards.map((c) => (
          <li key={c.memberId} className="member-card">
            <strong>{data.business}</strong>
            <span>{c.name}</span>
            {/* The server makes the QR code from the member's code alone. */}
            <span role="img" aria-label={`QR code for ${c.name}'s check-in code`} dangerouslySetInnerHTML={{ __html: c.qrSvg }} />
            <code>{c.code}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}
