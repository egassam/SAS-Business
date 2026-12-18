import { useEffect, useState } from "react";
import { Link } from "react-router";
import { HR_FILE_LABELS, HR_KIND_LABELS, HR_STATUS_LABELS } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { hr, type HrExpiring, type HrPacketSummary } from "../lib/hr";

/** HR: new-hire packets for employees and 1099 contractors, and staff licenses and insurance about to expire. */
export function Hr() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ packets: HrPacketSummary[]; expiring: HrExpiring[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  useEffect(() => {
    if (!businessId) return;
    hr.overview(businessId)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load HR."));
  }, [businessId]);

  const needsYou = data?.packets.filter((p) => p.status !== "cancelled" && p.status !== "sent" && p.toDo.length) ?? [];
  const waiting = data?.packets.filter((p) => p.status === "sent") ?? [];
  const done = data?.packets.filter((p) => p.status !== "cancelled" && p.status !== "sent" && !p.toDo.length) ?? [];
  const cancelled = data?.packets.filter((p) => p.status === "cancelled") ?? [];

  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <PageTitle sub="A packet for each new employee or 1099 contractor: they fill in and sign their forms from a link, and you add them to payroll in one step.">HR</PageTitle>
      <div className="stack" style={{ gap: "0.5rem" }}>
        <Link className="btn btn-block" to="/hr/new">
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
