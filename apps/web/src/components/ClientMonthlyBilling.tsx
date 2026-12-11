import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatCents } from "@sas/core";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { monthlyBilling, type MonthlyBilling } from "../lib/invoices";
import { Alert } from "./Alert";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const monthName = (ym: string) => new Date(`${ym}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * The client page's "Monthly billing": bill this client once a month by invoice
 * instead of checking out each visit. On the 1st a draft lists last month's visits.
 */
export function ClientMonthlyBilling({ businessId, clientId, clientName, canChange }: { businessId: string; clientId: string; clientName: string; canChange: boolean }) {
  const navigate = useNavigate();
  const [data, setData] = useState<MonthlyBilling | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => {
    monthlyBilling.get(businessId, clientId).then(setData).catch(() => setData(null));
  }, [businessId, clientId]);
  useEffect(load, [load]);
  if (!data) return null;

  async function turn(on: boolean) {
    const before = data!;
    setData({ ...before, on });
    setBusy(true);
    setMessage(null);
    try {
      const next = await monthlyBilling.set(businessId, clientId, { on });
      setData(next);
      setMessage({
        kind: "success",
        text: on
          ? `${clientName} is billed monthly, for visits from ${longDate(next.since!)} on. Their visits don't need checking out.`
          : `${clientName} pays at checkout again. Invoices already made stay as they are.`,
      });
    } catch (err) {
      setData(before);
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  async function invoiceNow() {
    setBusy(true);
    setMessage(null);
    try {
      const { id } = await monthlyBilling.invoiceNow(businessId, clientId);
      navigate(`/invoices/${id}`);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not make the invoice." });
      setBusy(false);
    }
  }

  const waiting = data.waitingVisits + data.waitingFees;
  return (
    <section className="card stack" aria-labelledby="monthly-billing-title">
      <h2 id="monthly-billing-title">Monthly billing</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {canChange ? (
        <label className="choice">
          <input type="checkbox" checked={data.on} disabled={busy} onChange={(e) => turn(e.target.checked)} />
          <span>
            <strong>Bill {clientName} monthly</strong>
            <span className="hint">Visits go on one invoice a month instead of being checked out. On the 1st, a draft invoice lists last month's visits for you to review and send.</span>
          </span>
        </label>
      ) : (
        <p className="muted">{data.on ? `${clientName} is billed monthly.` : `${clientName} pays at checkout.`}</p>
      )}
      {data.on && (
        <>
          <p style={{ margin: 0 }}>
            {waiting === 0
              ? "Nothing is waiting to be billed."
              : `${[data.waitingVisits ? plural(data.waitingVisits, "visit", "visits") : "", data.waitingFees ? plural(data.waitingFees, "fee", "fees") : ""].filter(Boolean).join(" and ")} waiting to be billed (${formatCents(data.waitingCents)} before tax).`}{" "}
            <span className="hint">The next draft is made {longDate(data.nextDraftDate)}.</span>
          </p>
          {data.drafts.length > 0 && (
            <ul className="visit-list" aria-label="Draft invoices to send">
              {data.drafts.map((d) => (
                <li key={d.id}>
                  <Link to={`/invoices/${d.id}`}>
                    Draft invoice{d.billingMonth ? ` for ${monthName(d.billingMonth)}` : ""}, {formatCents(d.totalCents)}
                  </Link>{" "}
                  <span className="hint">Review and send it.</span>
                </li>
              ))}
            </ul>
          )}
          {canChange && waiting > 0 && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={invoiceNow} disabled={busy}>
                Make the invoice now
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
