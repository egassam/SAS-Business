import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";
import { useSession } from "../lib/session";

export function Account() {
  const { me } = useSession();
  if (!me) return null;
  return (
    <div className="stack">
      <PageTitle>Account</PageTitle>
      <section className="card stack" aria-labelledby="profile-title">
        <h2 id="profile-title">Profile</h2>
        <dl>
          <dt className="legend">Name</dt>
          <dd>{me.user.name}</dd>
          <dt className="legend">Email</dt>
          <dd>{me.user.email}</dd>
        </dl>
      </section>
      <section className="card stack" aria-labelledby="security-title">
        <h2 id="security-title">Security</h2>
        <p>
          Two-step sign-in: <strong>{me.user.mfaEnabled ? "On" : "Off"}</strong>
        </p>
        {!me.user.mfaEnabled && (
          <Link className="btn" to="/account/two-step">
            Turn on two-step sign-in
          </Link>
        )}
        <p className="muted">For your protection you are signed out after {me.sessionIdleMinutes} minutes without activity.</p>
      </section>
    </div>
  );
}
