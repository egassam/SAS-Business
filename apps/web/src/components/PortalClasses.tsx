import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import type { MemberClassActions, MemberClasses as Classes } from "../lib/classes";
import { todayIn } from "../lib/dates";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { MemberClasses } from "./MemberClasses";

interface Person { id: string; name: string; age: "ok" | "ask" | "minor" }
interface Membership { id: string; planName: string; people: Person[]; classes: Extract<Classes, { offered: true }> }
interface View { phone: string; memberships: Membership[] }

/**
 * Adults on a membership someone else pays for book their own classes here (owner, 2026-12-23). With no date of birth on
 * file they're asked once. Under 18, the person who pays books. Nothing for anyone else.
 */
export function PortalClasses({ slug, business, signedOut }: { slug: string; business: string; signedOut: (err: unknown) => boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const url = `/api/portal/${slug}/member-classes`;
  const out = useRef(signedOut);
  out.current = signedOut;

  const load = useCallback(async () => {
    const v = await api<View>(url);
    setView(v);
    setError(null);
    return v;
  }, [url]);
  useEffect(() => {
    load().catch((err) => {
      if (!out.current(err)) setError("Your classes didn't load. Reload this page to try again.");
    });
  }, [load]);
  useEffect(() => {
    if (note) noteRef.current?.focus();
  }, [note]);

  if (!view?.memberships.length && !error) return null;
  return (
    <section className="card stack" aria-labelledby="portal-classes-title">
      <h2 id="portal-classes-title">Classes with your membership</h2>
      {error && <Alert kind="error">{error}</Alert>}
      <div ref={noteRef} tabIndex={-1}>{note && <Alert kind="success">{note}</Alert>}</div>
      {view?.memberships.map((m) => (
        <OneMembership
          key={m.id} url={url} phone={view.phone} membership={m} business={business} several={view.memberships.length > 1} load={load} signedOut={signedOut}
          onAdult={() => setNote("Thank you. You can book your classes now.")} onAct={() => setNote(null)}
        />
      ))}
    </section>
  );
}

function OneMembership({ url, phone, membership: m, business, several, load, onAdult, onAct, signedOut }: { url: string; phone: string; membership: Membership; business: string; several: boolean; load: () => Promise<View>; onAdult: () => void; onAct: () => void; signedOut: (err: unknown) => boolean }) {
  const adults = m.people.filter((p) => p.age === "ok");
  const actions = useMemo<MemberClassActions>(
    () => ({
      view: () => load().then((v): Classes => v.memberships.find((x) => x.id === m.id)?.classes ?? { offered: false }),
      book: (body) => {
        onAct();
        return api(`${url}/book`, { body });
      },
      cancel: (bookingId) => api(`${url}/cancel`, { body: { bookingId } }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url, load, m.id],
  );
  return (
    <div className="stack">
      {several && <h3>{m.planName}</h3>}
      {m.classes.included &&
        m.people.map((p) =>
          p.age === "minor" ? (
            <p key={p.id} style={{ margin: 0 }}>{p.name} is under 18, so the person who pays for the membership books {m.people.length > 1 ? "their" : "your"} classes. If that's wrong, ask {business}{phone ? ` at ${phone}` : ""}.</p>
          ) : p.age === "ask" ? (
            <BirthDate key={p.id} url={url} person={p} business={business} several={m.people.length > 1} signedOut={signedOut} onSaved={async (age) => {
              await load();
              if (age === "ok") onAdult();
            }} />
          ) : null,
        )}
      {(adults.length > 0 || !m.classes.included) && <MemberClasses key={adults.map((p) => p.id).join()} actions={actions} start={m.classes} people={adults} phone={phone} covered={several ? "nested" : "alone"} onError={signedOut} />}
    </div>
  );
}

function BirthDate({ url, person, business, several, onSaved, signedOut }: { url: string; person: Person; business: string; several: boolean; onSaved: (age: Person["age"]) => Promise<void>; signedOut: (err: unknown) => boolean }) {
  const [birthDate, setBirthDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ age: Person["age"] }>(`${url}/birth-date`, { body: { memberId: person.id, birthDate } });
      await onSaved(r.age);
    } catch (err) {
      if (signedOut(err)) return;
      setError(err instanceof ApiError ? err.message : "That didn't save. Please try again.");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate>
      <Field
        ref={input} label={several ? `${person.name}'s date of birth` : "Your date of birth"} type="date" autoComplete={several ? "off" : "bday"} max={todayIn(undefined)} value={birthDate}
        hint={`People 18 or older can book their own classes. We ask once. It's kept on ${several ? "their" : "your"} record at ${business} and used only to check ${several ? "their" : "your"} age.`}
        onChange={(e) => setBirthDate(e.target.value)} error={error ?? undefined}
      />
      {error && <p className="visually-hidden" role="alert">{error}</p>}
      <div className="row">
        <button className="btn" type="submit" disabled={busy}>Save{several && <span className="visually-hidden"> {person.name}'s date of birth</span>}</button>
      </div>
    </form>
  );
}
