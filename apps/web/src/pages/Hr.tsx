import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { HR_FILE_LABELS, HR_KIND_LABELS, HR_OFFER_STATE_LABELS, HR_STATUS_LABELS, type HrOfferState } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { hr, type HrExpiring, type HrPacketSummary } from "../lib/hr";
import { hrOffers, type HrOfferSummary } from "../lib/hrOffers";

/** HR: job offers, new-hire packets for employees and 1099 contractors, and staff licenses and insurance about to expire. */
export function Hr() {
  const { business } = useCurrentBusiness();
  const deleted = (useLocation().state as { deletedOffer?: string } | null)?.deletedOffer;
  const [data, setData] = useState<{ packets: HrPacketSummary[]; expiring: HrExpiring[] } | null>(null);
  const [offers, setOffers] = useState<HrOfferSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  useEffect(() => {
    if (!businessId) return;
    Promise.all([hr.overview(businessId), hrOffers.list(businessId)])
      .then(([d, o]) => {
        setOffers(o.offers);
        setData(d);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load HR."));
  }, [businessId]);

  const needsYou = data?.packets.filter((p) => p.status !== "cancelled" && p.status !== "sent" && p.toDo.length) ?? [];
  const waiting = data?.packets.filter((p) => p.status === "sent") ?? [];
  const done = data?.packets.filter((p) => p.status !== "cancelled" && p.status !== "sent" && !p.toDo.length) ?? [];
  const cancelled = data?.packets.filter((p) => p.status === "cancelled") ?? [];

  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <PageTitle sub="Offer someone the job. Once they accept, send a new-hire packet: they fill in and sign their forms from a link, and you add them to payroll in one step.">HR</PageTitle>
      {deleted && <Alert kind="success">{`${deleted}'s offer was deleted.`}</Alert>}
      <div className="stack" style={{ gap: "0.5rem" }}>
        <Link className="btn btn-block" to="/hr/offers/new">
          Make an offer
        </Link>
        <Link className="btn btn-secondary btn-block" to="/hr/new">
          Start a new-hire packet
        </Link>
        <Link className="btn btn-secondary btn-block" to="/hr/documents">
          Documents to sign
        </Link>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && data.expiring.length > 0 && (
        <section className="card stack" aria-labelledby="hr-expiring">
          <h2 id="hr-expiring">Licenses and insurance to renew</h2>
          <ul className="stack" style={{ margin: 0, paddingLeft: "1.2rem" }}>
            {data.expiring.map((f) => (
              <li key={f.id}>
                <Link to={`/hr/packets/${f.packetId}`}>{f.name}</Link>: {f.label || HR_FILE_LABELS[f.kind]} {f.state === "expired" ? "expired" : "expires"} {longDate(f.expiresOn)}
                {f.state === "expired" && (
                  <>
                    {" "}
                    <span className="badge badge-warn">Expired</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && <Offers offers={offers} />}
      {data && data.packets.length === 0 && <p>No packets yet. Start one when you hire someone.</p>}
      <PacketList title="Needs you" packets={needsYou} />
      <PacketList title="Waiting for them" packets={waiting} />
      <PacketList title="Done" packets={done} />
      {cancelled.length > 0 && (
        <details>
          <summary>Cancelled ({cancelled.length})</summary>
          <PacketList title="Cancelled" packets={cancelled} hideTitle />
        </details>
      )}
    </div>
  );
}

/** Offers that still need something, then the finished ones folded away. An accepted offer with a packet carries on in the packet lists. */
const OPEN_STATES: HrOfferState[] = ["question", "accepted", "expired", "waiting"];
function Offers({ offers }: { offers: HrOfferSummary[] }) {
  if (!offers.length) return null;
  const open = OPEN_STATES.flatMap((s) => offers.filter((o) => o.state === s));
  const past = offers.filter((o) => !OPEN_STATES.includes(o.state));
  return (
    <section className="stack" aria-labelledby="hr-offers">
      <h2 id="hr-offers">Offers</h2>
      {open.length > 0 ? <OfferList offers={open} /> : <p style={{ margin: 0 }}>No open offers.</p>}
      {past.length > 0 && (
        <details>
          <summary>Past offers ({past.length})</summary>
          <OfferList offers={past} />
        </details>
      )}
    </section>
  );
}

function OfferList({ offers }: { offers: HrOfferSummary[] }) {
  const next = (o: HrOfferSummary) =>
    o.state === "waiting" ? `Answer by ${longDate(o.replyBy)}.` : o.state === "question" ? "Open to answer it." : o.state === "accepted" ? "Open to send their new-hire paperwork." : o.state === "expired" ? "Open to give more time or close it." : "";
  return (
    <ul className="visit-list">
      {offers.map((o) => (
        <li key={o.id}>
          <Link className="card more-link" to={`/hr/offers/${o.id}`}>
            <strong>{o.name}</strong>
            <span>
              {HR_KIND_LABELS[o.kind]}, {o.jobTitle}. Starts {longDate(o.startDate)}.
            </span>
            <span className="hint">
              {HR_OFFER_STATE_LABELS[o.state]}. {next(o)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function PacketList({ title, packets, hideTitle }: { title: string; packets: HrPacketSummary[]; hideTitle?: boolean }) {
  if (!packets.length) return null;
  const id = `hr-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section className="stack" aria-labelledby={hideTitle ? undefined : id} aria-label={hideTitle ? title : undefined}>
      {!hideTitle && <h2 id={id}>{title}</h2>}
      <ul className="visit-list">
        {packets.map((p) => (
          <li key={p.id}>
            <Link className="card more-link" to={`/hr/packets/${p.id}`}>
              <strong>{p.name}</strong>
              <span>
                {HR_KIND_LABELS[p.kind]}
                {p.jobTitle ? `, ${p.jobTitle}` : ""}. Starts {longDate(p.startDate)}.
              </span>
              <span className="hint">
                {p.linkExpired ? "The link expired. Open to send a new one." : p.toDo[0] ?? HR_STATUS_LABELS[p.status]}
                {p.i9Late ? " The I-9 is late." : ""}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
