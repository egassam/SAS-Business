import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { BackLink } from "../components/BackLink";
import { formatCents, parseDollars, rewardProblem } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

interface Settings {
  loyaltyVisits: number | null;
  loyaltyCreditCents: number | null;
  referralCreditCents: number | null;
  given: {
    loyalty: { count: number; cents: number };
    referral: { count: number; cents: number };
  };
}

const dollars = (c: number | null) =>
  c ? (c / 100).toFixed(2).replace(/\.00$/, "") : "";

/** Loyalty and referral rewards, paid as account credit the client spends at checkout. */
export function Rewards() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<Settings | null>(null);
  const [loyaltyOn, setLoyaltyOn] = useState(false);
  const [visits, setVisits] = useState("10");
  const [loyaltyAmount, setLoyaltyAmount] = useState("");
  const [referralOn, setReferralOn] = useState(false);
  const [referralAmount, setReferralAmount] = useState("");
  const [msg, setMsg] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  // Reloads only for another business, and a late answer from an earlier load is dropped, so typing is kept.
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId) return;
    let current = true;
    api<Settings>(`/api/businesses/${businessId}/reward-settings`)
      .then((r) => {
        if (!current) return;
        setS(r);
        setLoyaltyOn(r.loyaltyVisits !== null);
        setVisits(String(r.loyaltyVisits ?? 10));
        setLoyaltyAmount(dollars(r.loyaltyCreditCents) || "20");
        setReferralOn(r.referralCreditCents !== null);
        setReferralAmount(dollars(r.referralCreditCents) || "10");
      })
      .catch((e) =>
        current &&
        setMsg({
          kind: "error",
          text: e instanceof ApiError ? e.message : "Could not load rewards.",
        }),
      );
    return () => {
      current = false;
    };
  }, [businessId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Rewards</PageTitle>
        <Alert kind="info">
          Only the owner, admins and managers can set rewards.
        </Alert>
      </div>
    );
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    const n = Number(visits);
    const loyaltyCents = loyaltyOn ? parseDollars(loyaltyAmount) : null;
    const referralCents = referralOn ? parseDollars(referralAmount) : null;
    if (loyaltyOn && !loyaltyCents)
      return setMsg({
        kind: "error",
        text: "Enter the loyalty reward in dollars, like 20.",
      });
    if (referralOn && !referralCents)
      return setMsg({
        kind: "error",
        text: "Enter the referral reward in dollars, like 10.",
      });
    const body = {
      loyaltyVisits: loyaltyOn ? (Number.isInteger(n) ? n : 0) : null,
      loyaltyCreditCents: loyaltyCents,
      referralCreditCents: referralCents,
    };
    const problem = rewardProblem(body);
    if (problem) return setMsg({ kind: "error", text: problem });
    try {
      await api(`/api/businesses/${business!.id}/reward-settings`, {
        method: "PUT",
        body,
      });
      setMsg({ kind: "success", text: "Rewards saved." });
      load();
    } catch (err) {
      setMsg({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Rewards didn't save.",
      });
    }
  }

  return (
    <div className="stack">
      <BackLink fallback="marketing" />
      <PageTitle sub="Thank loyal clients and the people who send you new ones.">
        Rewards
      </PageTitle>
      <p className="hint" style={{ margin: 0 }}>
        Rewards are added to the client's account credit when a visit is checked
        out, and they spend it at checkout. In your reports they show as
        "Rewards given".
      </p>
      {!s && !msg && <p role="status">Loading…</p>}
      {s && (
        <form className="stack" onSubmit={save} noValidate>
          <div className="card">
            <fieldset className="stack">
              <legend className="card-legend">Loyalty reward</legend>
              <label className="choice">
                <input
                  type="checkbox"
                  checked={loyaltyOn}
                  onChange={(e) => setLoyaltyOn(e.target.checked)}
                />
                <span>
                  <strong>Reward regular clients</strong>
                  <span className="hint">
                    For example, $20 credit every 10th visit.
                  </span>
                </span>
              </label>
              {loyaltyOn && (
                <>
                  <Field
                    label="Every how many visits"
                    type="number"
                    inputMode="numeric"
                    min={2}
                    max={50}
                    value={visits}
                    onChange={(e) => setVisits(e.target.value)}
                  />
                  <Field
                    label="Reward in dollars"
                    inputMode="decimal"
                    value={loyaltyAmount}
                    onChange={(e) => setLoyaltyAmount(e.target.value)}
                  />
                </>
              )}
              {s.given.loyalty.count > 0 && (
                <p className="hint" style={{ margin: 0 }}>
                  Given so far: {s.given.loyalty.count} (
                  {formatCents(s.given.loyalty.cents)}).
                </p>
              )}
            </fieldset>
          </div>
          <div className="card">
            <fieldset className="stack">
              <legend className="card-legend">Referral reward</legend>
              <label className="choice">
                <input
                  type="checkbox"
                  checked={referralOn}
                  onChange={(e) => setReferralOn(e.target.checked)}
                />
                <span>
                  <strong>Reward clients who refer someone</strong>
                  <span className="hint">
                    Given when the new client's first visit is checked out. Add
                    who referred them on the new client's page.
                  </span>
                </span>
              </label>
              {referralOn && (
                <Field
                  label="Referral reward in dollars"
                  inputMode="decimal"
                  value={referralAmount}
                  onChange={(e) => setReferralAmount(e.target.value)}
                />
              )}
              {s.given.referral.count > 0 && (
                <p className="hint" style={{ margin: 0 }}>
                  Given so far: {s.given.referral.count} (
                  {formatCents(s.given.referral.cents)}).
                </p>
              )}
            </fieldset>
          </div>
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <button className="btn btn-block" type="submit">
            Save rewards
          </button>
        </form>
      )}
      <p className="hint" style={{ margin: 0 }}>
        Let clients know: a{" "}
        <Link to="/marketing/designs">"refer a friend" design</Link> is ready in
        the design studio.
      </p>
    </div>
  );
}
