import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { deletionStatus, type DeletionStatus } from "../lib/social";
import { PLATFORM_CONTACT } from "./SmsTerms";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

/**
 * How to delete the Facebook and Instagram data No SAS Business keeps (owner, 2026-12-17). Public: Meta's
 * "Data deletion instructions URL", and the status page Meta shows with a confirmation code after someone
 * removes No SAS Business in their Facebook settings (/data-deletion?code=...).
 */
export function DataDeletion() {
  const [params, setParams] = useSearchParams();
  const code = (params.get("code") ?? "").trim();
  const [entered, setEntered] = useState(code);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<{ code: string; status: DeletionStatus } | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!code) return;
    let live = true;
    setChecking(true);
    setLoadError(null);
    deletionStatus(code)
      .then((status) => {
        if (live) setResult({ code, status });
      })
      .catch((e) => {
        if (live) setLoadError(e instanceof ApiError && e.status === 429 ? "Too many checks. Try again in a minute." : "Couldn't check that code. Try again in a minute.");
      })
      .finally(() => {
        if (live) setChecking(false);
      });
    return () => {
      live = false;
    };
  }, [code]);

  function check(e: FormEvent) {
    e.preventDefault();
    const c = entered.trim();
    setError(null);
    if (!c) {
      setError("Enter the confirmation code Facebook showed you.");
      return;
    }
    setResult(null);
    setParams({ code: c });
  }

  return (
    <div className="stack" style={{ maxWidth: "44rem", overflowWrap: "anywhere" }}>
      <PageTitle sub="Last updated December 17, 2026">Deleting your Facebook and Instagram data</PageTitle>

      {code && (
        <div aria-live="polite">
          {checking && <p className="muted">Checking your request…</p>}
          {loadError && <Alert kind="error">{loadError}</Alert>}
          {result?.status.found === true && (
            <Alert kind="success">
              Request {result.code.toUpperCase()}: done.{" "}
              {result.status.removed > 0
                ? `On ${day(result.status.completedAt ?? result.status.requestedAt)}, No SAS Business deleted ${result.status.removed === 1 ? "1 Facebook connection" : `${result.status.removed} Facebook connections`} made with your Facebook account.`
                : `No SAS Business had nothing stored for your Facebook account, so there was nothing to delete (checked ${day(result.status.requestedAt)}).`}
            </Alert>
          )}
          {result?.status.found === false && (
            <Alert kind="info">
              We couldn&apos;t find a request with the code {result.code}. Check the code, or email <a href={`mailto:${PLATFORM_CONTACT}`}>{PLATFORM_CONTACT}</a>.
            </Alert>
          )}
        </div>
      )}

      <section className="stack" aria-labelledby="dd-what">
        <h2 id="dd-what">What No SAS Business keeps from Facebook</h2>
        <p>
          A business&apos;s owner can connect the business&apos;s Facebook Page, and the Instagram account linked to it, so the business can post its own marketing posts from No SAS Business. For each connection, No SAS
          Business keeps:
        </p>
        <ul>
          <li>the Page&apos;s and the Instagram account&apos;s names and ids,</li>
          <li>the Page&apos;s sign-in key from Facebook, so posts can go out at the time the business chose,</li>
          <li>the id Facebook gives the person who connected it, so a request from Facebook to delete their data can be matched.</li>
        </ul>
        <p>
          All of it is encrypted. No SAS Business doesn&apos;t read your profile, friends or messages, and doesn&apos;t use anything from Facebook or Instagram for advertising. See the{" "}
          <Link to="/privacy">privacy policy</Link>.
        </p>
      </section>

      <section className="stack" aria-labelledby="dd-how">
        <h2 id="dd-how">How to delete it</h2>
        <p>Any one of these deletes it:</p>
        <ol className="stack">
          <li>
            <strong>In No SAS Business</strong> (the business&apos;s owner): open Marketing, then Facebook and Instagram, and press <strong>Disconnect</strong>. It&apos;s deleted right away.
          </li>
          <li>
            <strong>On Facebook:</strong> open Settings &amp; privacy, then Settings, then <strong>Business integrations</strong> (on some phones, <strong>Apps and websites</strong>). Choose No SAS Business and press{" "}
            <strong>Remove</strong>. Facebook tells No SAS Business, which deletes everything kept for your Facebook account right away. Facebook shows you a confirmation code you can check below.
          </li>
          <li>
            <strong>By email:</strong> write to <a href={`mailto:${PLATFORM_CONTACT}`}>{PLATFORM_CONTACT}</a> with &quot;Delete my Facebook data&quot; and the business&apos;s name. It&apos;s deleted within 30 days and
            you get a reply when it&apos;s done.
          </li>
        </ol>
      </section>

      <section className="stack" aria-labelledby="dd-stays">
        <h2 id="dd-stays">What stays</h2>
        <ul>
          <li>The business&apos;s own posts in its post planner (its drafts and pictures). Posts already on Facebook or Instagram stay there; delete them on Facebook or Instagram.</li>
          <li>Posts that were waiting to go out are stopped and marked as not sent.</li>
          <li>Security records that a connection was removed, with ids only and nothing from Facebook, kept for 6 years as HIPAA requires.</li>
        </ul>
      </section>

      <section className="stack" aria-labelledby="dd-check">
        <h2 id="dd-check">Check a request</h2>
        <form className="stack" onSubmit={check} noValidate>
          <Field
            label="Confirmation code"
            hint="The code Facebook showed after you removed No SAS Business."
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={entered}
            error={error ?? undefined}
            onChange={(e) => setEntered(e.target.value)}
          />
          <div>
            <button type="submit" className="btn">
              Check
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
