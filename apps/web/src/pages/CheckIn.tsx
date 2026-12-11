import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { door, memberships, type CheckInResult } from "../lib/memberships";

type Found = { memberId: string; accountId: string; clientId: string; name: string; planName: string };

/** The browser's barcode reader, where there is one (most Android phones; not every iPhone). */
type Detector = { detect: (src: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> };
const detectorClass = (): (new (o: { formats: string[] }) => Detector) | null =>
  (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector ?? null;

/**
 * Check-in (owner, 2026-12-11): scan the member's QR code (with a scanner, which types it, or the phone's
 * camera) or search their name. Shows whether they may come in and counts the visit. Opening a door from
 * the phone: staff can open it here for someone checked in, once the owner has set up the Kisi door.
 */
export function CheckIn() {
  const { business } = useCurrentBusiness();
  const [code, setCode] = useState("");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [result, setResult] = useState<CheckInResult | null>(null);
  const [last, setLast] = useState<{ code?: string; memberId?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [doorReady, setDoorReady] = useState(false);
  const [doorMsg, setDoorMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (result) resultRef.current?.focus();
    setDoorMsg(null);
  }, [result]);
  useEffect(() => {
    if (!business) return;
    door.status(business.id).then((r) => setDoorReady(r.ready)).catch(() => setDoorReady(false));
  }, [business]);

  async function openDoor(memberId: string) {
    if (!business) return;
    setBusy(true);
    setDoorMsg(null);
    try {
      await door.open(business.id, memberId);
      setDoorMsg({ ok: true, text: "The door is open." });
    } catch (err) {
      setDoorMsg({ ok: false, text: err instanceof ApiError ? err.message : "The door didn't open. Try again." });
    } finally {
      setBusy(false);
    }
  }

  // Camera scanning: looks for a QR code a few times a second until one is found or scanning stops.
  useEffect(() => {
    const D = detectorClass();
    if (!scanning || !D) return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const detector = new D({ formats: ["qr_code"] });
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        const v = videoRef.current!;
        v.srcObject = s;
        void v.play();
        const tick = async () => {
          if (stopped) return;
          try {
            const codes = await detector.detect(v);
            if (codes[0]?.rawValue) {
              setScanning(false);
              void checkIn({ code: codes[0].rawValue });
              return;
            }
          } catch {
            /* not ready yet */
          }
          timer = window.setTimeout(tick, 250);
        };
        void tick();
      })
      .catch(() => {
        setScanning(false);
        setError("The camera couldn't be opened. Type the code or search the name instead.");
      });
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  if (!business) return null;

  async function checkIn(who: { code?: string; memberId?: string }, override = false) {
    setError(null);
    setBusy(true);
    try {
      const r = await memberships.checkIn(business!.id, { ...who, override });
      setResult(r);
      setLast(who);
      setCode("");
      setFound(null);
      setQ("");
    } catch (e) {
      setResult(null);
      setError(e instanceof ApiError ? e.message : "Check-in didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function search(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (q.trim().length < 2) return setError("Type at least two letters of the name.");
    try {
      setFound((await memberships.search(business!.id, q.trim())).members);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Search didn't work.");
    }
  }

  const visits = (r: CheckInResult) => `${r.visitsThisMonth} visit${r.visitsThisMonth === 1 ? "" : "s"} this month${r.visitsAllowed !== null ? ` of ${r.visitsAllowed}` : ""}`;

  return (
    <div className="stack" style={{ maxWidth: "40rem" }}>
      <PageTitle>Check in</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}

      {result && (
        <div ref={resultRef} tabIndex={-1} className={`card stack checkin-result ${result.checkedIn ? "ok" : "no"}`} role="status" aria-live="polite">
          <h2 style={{ margin: 0 }}>{result.checkedIn ? `${result.name} is checked in` : `${result.name} is not checked in`}</h2>
          <span>
            {result.planName} · <span className={result.checkedIn && !result.pastDue ? undefined : "error-text"}>{result.statusLabel}</span> · {visits(result)}
          </span>
          {result.reason && <strong className="error-text">{result.reason}</strong>}
          {result.overridden && <span className="hint">Let in anyway (recorded).</span>}
          {result.pastDue && <span className="error-text">A payment is late. Take it at checkout.</span>}
          {doorMsg && <strong className={doorMsg.ok ? undefined : "error-text"}>{doorMsg.text}</strong>}
          <div className="row">
            {result.checkedIn && doorReady && (
              <button type="button" className="btn" disabled={busy} onClick={() => openDoor(result.memberId)}>
                Open the door
              </button>
            )}
            {!result.checkedIn && last && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => checkIn(last, true)}>
                Let {result.name} in anyway
              </button>
            )}
            <Link className="btn btn-secondary" to={`/memberships/${result.accountId}`}>
              Open membership
            </Link>
            {(result.pastDue || result.status === "stopped") && (
              <Link className="btn btn-secondary" to={`/checkout?clientId=${result.clientId}&charge=all`}>
                Take payment
              </Link>
            )}
          </div>
        </div>
      )}

      <form
        className="card stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!code.trim()) return setError("Scan or type the member's code.");
          void checkIn({ code });
        }}
      >
        <h2>Scan or type the code</h2>
        <Field
          ref={codeRef}
          label="Member code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          hint="Like MBR-7K3M-Q9XD-2WPA. A barcode scanner types it in for you."
        />
        <div className="row">
          <button type="submit" className="btn" disabled={busy}>
            Check in
          </button>
          {detectorClass() && (
            <button type="button" className="btn btn-secondary" onClick={() => setScanning(!scanning)}>
              {scanning ? "Stop the camera" : "Scan with the camera"}
            </button>
          )}
        </div>
        {scanning && <video ref={videoRef} muted playsInline aria-label="Camera view for scanning the member's QR code" style={{ width: "100%", maxWidth: "24rem", borderRadius: "var(--radius)" }} />}
      </form>

      <form className="card stack" onSubmit={search} noValidate>
        <h2>Or search a name</h2>
        <Field label="Member's name" type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
        <div>
          <button type="submit" className="btn btn-secondary">
            Search
          </button>
        </div>
        {found && (
          <div role="status">
            {found.length === 0 ? (
              <p className="muted">No member by that name.</p>
            ) : (
              <ul className="visit-list" aria-label="Members found">
                {found.map((f) => (
                  <li key={f.memberId} className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{f.name}</strong>
                      <br />
                      <span className="hint">{f.planName}</span>
                    </span>
                    <button type="button" className="btn" disabled={busy} onClick={() => checkIn({ memberId: f.memberId })}>
                      Check in<span className="visually-hidden"> {f.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
