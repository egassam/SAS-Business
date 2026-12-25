import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { hrOfferAcceptProblems } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { Field } from "../components/Field";
import { OfferLetter, OfferMessages, OfferRows } from "../components/OfferParts";
import { PoweredBy } from "../components/SasLogo";
import { SignatureImage, SignaturePad } from "../components/SignaturePad";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { offerLink, type OfferLinkInfo } from "../lib/hrOffers";

const fid = (key: string) => `f-${key.replace(/\./g, "-")}`;
type Mode = "choose" | "accept" | "ask" | "decline";

/**
 * The page a job offer opens on: read it, then accept (with a signature), ask a question or decline.
 * No sign-in: the private link's token (after "#") is the key. Afterwards the same link opens their copy.
 */
export function HrOfferPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [info, setInfo] = useState<OfferLinkInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("choose");
  const [agree, setAgree] = useState(false);
  const [sig, setSig] = useState<{ name: string; method: "typed" | "drawn"; drawing: string }>({ name: "", method: "typed", drawing: "" });
  const [words, setWords] = useState("");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeading = () => requestAnimationFrame(() => headingRef.current?.focus());

  const load = useCallback(async () => {
    const r = await offerLink.open(token);
    setInfo(r);
    document.title = `Your offer from ${r.business}`;
  }, [token]);
  useEffect(() => {
    document.title = "Your offer";
    if (!token) {
      setLoadError("This link is not complete. Please open the whole link you were sent, or ask for a new one.");
      return;
    }
    load().catch((e) => setLoadError(e instanceof ApiError ? e.message : "This link is not available."));
  }, [token, load]);

  if (loadError)
    return (
      <main className="booking stack" id="main">
        <h1>Your offer</h1>
        <Alert kind="error">{loadError}</Alert>
        <PoweredBy />
      </main>
    );
  if (!info)
    return (
      <main className="booking" id="main">
        <p role="status">Loading your offer…</p>
      </main>
    );

  function go(m: Mode) {
    setMode(m);
    setWords("");
    setProblems({});
    setError(null);
    setAsked(false);
    focusHeading();
  }

  async function answer(action: () => Promise<unknown>, fallback: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
      setMode("choose");
      focusHeading();
    } catch (e) {
      if (e instanceof ApiError && e.code === "form_problems") {
        setProblems((e.data.problems as Record<string, string>) ?? {});
        requestAnimationFrame(() => summaryRef.current?.focus());
      } else setError(e instanceof ApiError ? e.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function accept(e: FormEvent) {
    e.preventDefault();
    const signature = sig.method === "drawn" ? sig : { name: sig.name, method: "typed" as const };
    const found = hrOfferAcceptProblems({ agree, signature });
    setProblems(found);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    void answer(() => offerLink.accept(token, agree, signature), "Your answer could not be sent. Please try again.");
  }

  function ask(e: FormEvent) {
    e.preventDefault();
    if (!words.trim()) {
      setProblems({ words: "Type your question." });
      document.getElementById("offer-words")?.focus();
      return;
    }
    setProblems({});
    void answer(async () => {
      await offerLink.ask(token, words.trim());
      setAsked(true);
    }, "Your question could not be sent. Please try again.");
  }

  function decline(e: FormEvent) {
    e.preventDefault();
    void answer(() => offerLink.decline(token, words.trim()), "Your answer could not be sent. Please try again.");
  }

  const problemList = Object.entries(problems);
  const heading = info.status === "accepted" ? "You accepted this offer" : info.status === "declined" ? "You declined this offer" : mode === "accept" ? "Accept the offer" : mode === "ask" ? "Ask a question" : mode === "decline" ? "Decline the offer" : info.expired ? "The date to answer has passed" : "Your answer";
  const back = (
    <button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={() => go("choose")}>
      Go back
    </button>
  );

  return (
    <main className="booking stack" id="main" style={{ overflowWrap: "anywhere" }}>
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoDataUrl && <img src={info.logoDataUrl} alt="" className="business-logo" />}
        <div>
          <p className="muted" style={{ margin: 0 }}>{info.business}</p>
          <h1 style={{ margin: 0 }}>{info.kind === "employee" ? "Your job offer" : "Your offer of work"}</h1>
        </div>
      </header>
      {info.status === "sent" && !info.expired && <p style={{ margin: 0 }}>Hi {info.name.split(/\s+/)[0]}. Please read this and answer by {longDate(info.replyBy)}.</p>}

      {info.note && (
        <section className="card stack" aria-labelledby="note-title">
          <h2 id="note-title">A note for you</h2>
          <p className="pre-line" style={{ margin: 0 }}>{info.note}</p>
        </section>
      )}
      <section className="card stack" aria-labelledby="terms-title">
        <h2 id="terms-title">The offer</h2>
        <OfferRows rows={info.rows} />
        {info.fileName && (
          <button type="button" className="btn btn-secondary no-print" style={{ justifySelf: "start" }} onClick={() => offerLink.openFile(token).catch(() => setError("That file could not be opened. Please try again."))}>
            Open the attached PDF: {info.fileName}
          </button>
        )}
      </section>
      <section className="card stack" aria-labelledby="letter-title">
        <h2 id="letter-title">The letter</h2>
        <OfferLetter text={info.letter} />
        {info.signature && (
          <>
            {info.signature.method === "drawn" && info.signature.drawing && <SignatureImage drawing={info.signature.drawing} name={info.signature.name} />}
            <p style={{ margin: 0 }}>
              Accepted and signed by <strong>{info.signature.name}</strong> on {longDate(info.signature.signedOn)}.
            </p>
          </>
        )}
      </section>
      {info.messages.length > 0 && (
        <section className="card stack" aria-labelledby="messages-title">
          <h2 id="messages-title">Messages</h2>
          <OfferMessages messages={info.messages} them="You" us={info.business} />
        </section>
      )}

      <section className="card stack no-print" aria-labelledby="answer-title">
        <h2 id="answer-title" ref={headingRef} tabIndex={-1}>
          {heading}
        </h2>
        {error && <Alert kind="error">{error}</Alert>}

        {info.status === "accepted" && (
          <>
            <p style={{ margin: 0 }}>Thank you. {info.business} has your answer and will send your paperwork next. This link opens your signed copy for 30 days, so print it or save it as a PDF.</p>
            <button type="button" className="btn btn-secondary btn-block" onClick={() => window.print()}>
              Print or save my copy
            </button>
          </>
        )}
        {info.status === "declined" && <p style={{ margin: 0 }}>{info.business} has your answer. If you change your mind, please contact them.</p>}

        {info.status === "sent" && mode === "choose" && (
          <>
            {asked && <Alert kind="success">Your question was sent. {info.business} will send you a new link with their answer.</Alert>}
            {!asked && info.questionOpen && <p style={{ margin: 0 }}>{info.business} has your question and will send you a new link with their answer.</p>}
            {info.expired ? (
              <p style={{ margin: 0 }}>This offer was open until {longDate(info.replyBy)}. If you're still interested, ask {info.business} for more time.</p>
            ) : (
              <button type="button" className="btn btn-block" onClick={() => go("accept")}>
                Accept the offer
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-block" onClick={() => go("ask")}>
              {info.expired ? "Ask for more time" : "Ask a question or for a change"}
            </button>
            <button type="button" className="btn btn-secondary btn-block" onClick={() => go("decline")}>
              Decline the offer
            </button>
          </>
        )}

        {info.status === "sent" && mode === "accept" && (
          <form className="stack" onSubmit={accept} noValidate>
            {problemList.length > 0 && (
              <div className="alert alert-error error-summary" role="alert" tabIndex={-1} ref={summaryRef} aria-labelledby="problems-title">
                <h3 id="problems-title">Please check {problemList.length === 1 ? "this answer" : `these ${problemList.length} answers`}</h3>
                <ul>
                  {problemList.map(([k, v]) => (
                    <li key={k}>
                      <a href={`#${fid(k)}`}>{v}</a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <label className="choice">
                <input id={fid("agree")} type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} aria-describedby={problems.agree ? "agree-error" : undefined} />
                <span>I have read the offer and the letter above, and I accept.</span>
              </label>
              {problems.agree && <span id="agree-error" className="error-text">{problems.agree}</span>}
            </div>
            <fieldset>
              <legend className="legend">How do you want to sign?</legend>
              <div className="choice-list compact-list">
                <label className="choice compact">
                  <input type="radio" name="sign-method" checked={sig.method === "typed"} onChange={() => setSig({ ...sig, method: "typed" })} />
                  <span>Type my name</span>
                </label>
                <label className="choice compact">
                  <input type="radio" name="sign-method" checked={sig.method === "drawn"} onChange={() => setSig({ ...sig, method: "drawn" })} />
                  <span>Draw my signature</span>
                </label>
              </div>
            </fieldset>
            {sig.method === "drawn" && (
              <div className="stack" style={{ gap: "0.5rem" }}>
                <p id="draw-hint" className="hint" style={{ margin: 0 }}>Draw with your finger, a stylus or the mouse in the box below.</p>
                <SignaturePad id={fid("signature.drawing")} value={sig.drawing} onChange={(d) => setSig((x) => ({ ...x, drawing: d }))} error={problems["signature.drawing"]} describedBy="draw-hint" />
              </div>
            )}
            <Field
              id={fid("signature.name")}
              label="Your full name"
              hint={sig.method === "drawn" ? "Under your signature, so we know who signed." : "Typing your name here is your signature."}
              value={sig.name}
              maxLength={120}
              onChange={(e) => setSig({ ...sig, name: e.target.value })}
              error={problems["signature.name"]}
              autoComplete="name"
            />
            <p style={{ margin: 0 }}>Date: {longDate(info.today)}</p>
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Sign and accept"}
            </button>
            {back}
          </form>
        )}

        {info.status === "sent" && mode === "ask" && (
          <form className="stack" onSubmit={ask} noValidate>
            <TextArea id="offer-words" label="Your question, or what you'd like changed" rows={4} maxLength={2000} value={words} onChange={(e) => setWords(e.target.value)} error={problems.words} />
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Send my question"}
            </button>
            {back}
          </form>
        )}

        {info.status === "sent" && mode === "decline" && (
          <form className="stack" onSubmit={decline} noValidate>
            <TextArea id="offer-words" label="Reason (optional)" rows={3} maxLength={2000} value={words} onChange={(e) => setWords(e.target.value)} hint={`Only ${info.business} sees it.`} />
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Decline the offer"}
            </button>
            {back}
          </form>
        )}
      </section>
      {info.phone && <p className="hint">Questions? Call {info.business} at {info.phone}.</p>}
      <PoweredBy />
    </main>
  );
}
