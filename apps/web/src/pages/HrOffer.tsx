import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { HR_KIND_LABELS, HR_OFFER_REPLY_DAYS, HR_OFFER_STATE_LABELS } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { OfferLetter, OfferLinkBox, OfferMessages, OfferRows } from "../components/OfferParts";
import { PageTitle } from "../components/PageTitle";
import { SignatureImage } from "../components/SignaturePad";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, dayIn, longDate } from "../lib/dates";
import { hrOffers, offerLinkUrl, type HrOfferDetail } from "../lib/hrOffers";

type Msg = { kind: "success" | "error"; text: string } | null;

/** One offer, for the owner: where it stands, their questions, sending it again, and starting the paperwork once accepted. */
export function HrOffer() {
  const { offerId = "" } = useParams();
  const navigate = useNavigate();
  const { business } = useCurrentBusiness();
  const businessId = business?.id;
  const [o, setO] = useState<HrOfferDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [link, setLink] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [replyBy, setReplyBy] = useState("");
  const [dateError, setDateError] = useState<string | undefined>();
  const [tell, setTell] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!businessId) return;
    try {
      const r = await hrOffers.get(businessId, offerId);
      setO(r);
      const later = addDays(r.today, HR_OFFER_REPLY_DAYS);
      setReplyBy(r.replyBy >= r.today ? r.replyBy : later > r.startDate ? r.startDate : later);
    } catch (e) {
      setLoadError(e instanceof ApiError ? e.message : "Could not load this offer.");
    }
  }, [businessId, offerId]);
  useEffect(() => void load(), [load]);

  if (loadError)
    return (
      <div className="stack">
        <Link to="/hr">← HR</Link>
        <Alert kind="error">{loadError}</Alert>
      </div>
    );
  if (!o || !businessId) return <p role="status">Loading…</p>;

  const practice = business?.plan?.status === "practice";
  const first = o.name.split(/\s+/)[0];
  const open = o.status === "sent";

  async function run(action: () => Promise<Msg>, fallback: string) {
    setMsg(null);
    setDateError(undefined);
    setBusy(true);
    try {
      const m = await action();
      await load();
      setMsg(m);
    } catch (e) {
      const date = e instanceof ApiError && e.code === "form_problems" ? (e.data.problems as Record<string, string>)?.replyBy : undefined;
      setDateError(date);
      setMsg({ kind: "error", text: date ?? (e instanceof ApiError ? e.message : fallback) });
    } finally {
      setBusy(false);
      window.scrollTo(0, 0);
    }
  }

  const send = (email: boolean) =>
    run(async () => {
      const r = await hrOffers.send(businessId, o.id, { message: message.trim(), replyBy, ...(email ? { emailTo: { base: window.location.origin } } : {}) });
      setLink(offerLinkUrl(r.token));
      setMessage("");
      if (email && !r.emailed) return { kind: "error", text: "The email could not be sent. Copy the link below and send it yourself." };
      return { kind: "success", text: `${email ? `Emailed to ${o.email}.` : "Here's a new link to send them."} The old link no longer works.` };
    }, "Could not send it.");

  const close = () => {
    if (!window.confirm(`Close ${o.name}'s offer? The link stops working.`)) return;
    void run(async () => {
      const wanted = open && tell && !practice;
      const r = await hrOffers.withdraw(businessId, o.id, wanted);
      setLink(null);
      return wanted && !r.emailed ? { kind: "error", text: `The offer is closed, but the email could not be sent. Tell ${first} yourself.` } : { kind: "success", text: r.emailed ? `The offer is closed, and ${first} was emailed.` : "The offer is closed." };
    }, "Could not close it.");
  };

  async function remove() {
    if (!window.confirm(`Delete ${o!.name}'s offer for good? Its messages go too, and the link stops working.`)) return;
    setMsg(null);
    setBusy(true);
    try {
      await hrOffers.remove(businessId!, o!.id);
      navigate("/hr", { state: { deletedOffer: o!.name } });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof ApiError ? e.message : "Could not delete it." });
      setBusy(false);
      window.scrollTo(0, 0);
    }
  }

  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <Link to="/hr">← HR</Link>
      <PageTitle sub={`${HR_KIND_LABELS[o.kind]}, ${o.jobTitle}. Sent ${longDate(dayIn(o.sentAt, business?.timezone))} to ${o.email}.`}>{`Offer for ${o.name}`}</PageTitle>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}

      <section className="card stack" aria-labelledby="offer-state">
        <h2 id="offer-state">{HR_OFFER_STATE_LABELS[o.state]}</h2>
        {o.state === "waiting" && <p style={{ margin: 0 }}>They can answer until {longDate(o.replyBy)}.</p>}
        {o.state === "question" && <p style={{ margin: 0 }}>Answer below, or change the offer. {o.replyBy < o.today ? "The date to answer by has passed, so give them a new one." : `They can answer until ${longDate(o.replyBy)}.`}</p>}
        {o.state === "expired" && <p style={{ margin: 0 }}>The date to answer by was {longDate(o.replyBy)}. Give them more time below, or close the offer.</p>}
        {o.state === "declined" && <p style={{ margin: 0 }}>You can change the offer and send it again.</p>}
        {o.state === "accepted" && (
          <>
            <p style={{ margin: 0 }}>Their new-hire packet is filled in from this offer. Check it and send it.</p>
            <Link className="btn btn-block no-print" to={`/hr/new?offer=${o.id}`}>
              Send the new-hire paperwork
            </Link>
          </>
        )}
        {o.packetId && (
          <Link className="btn btn-secondary btn-block no-print" to={`/hr/packets/${o.packetId}`}>
            Open their new-hire packet
          </Link>
        )}
        {(open || o.status === "declined") && (
          <Link className="btn btn-secondary btn-block no-print" to={`/hr/offers/${o.id}/edit`}>
            Change the offer
          </Link>
        )}
        {link && <OfferLinkBox url={link} name={o.name} replyBy={o.replyBy} />}
      </section>

      {o.messages.length > 0 && (
        <section className="card stack" aria-labelledby="offer-messages">
          <h2 id="offer-messages">Messages</h2>
          <OfferMessages messages={o.messages} them={o.name} us="You" />
        </section>
      )}

      {open && (
        <form
          className="card stack no-print"
          aria-labelledby="offer-again"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void send(!practice);
          }}
          noValidate
        >
          <h2 id="offer-again">{o.state === "question" ? "Answer them" : "Send it again"}</h2>
          <TextArea label={o.state === "question" ? "Your answer" : "Message to them (optional)"} rows={3} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} hint="They read it with the offer, from their private link." />
          <Field label="Answer by" type="date" value={replyBy} onChange={(e) => setReplyBy(e.target.value)} error={dateError} />
          {!practice && (
            <button className="btn btn-block" type="submit" disabled={busy}>
              Email them a new link
            </button>
          )}
          <button className={`btn btn-block${practice ? "" : " btn-secondary"}`} type="button" disabled={busy} onClick={() => void send(false)}>
            Get a new link to send myself
          </button>
        </form>
      )}

      <section className="card stack" aria-labelledby="offer-terms">
        <h2 id="offer-terms">{o.signature ? "What they accepted" : "The offer"}</h2>
        {o.details.note && <p className="pre-line" style={{ margin: 0 }}>{o.details.note}</p>}
        <OfferRows rows={o.rows} />
        {o.file && (
          <a href={hrOffers.fileUrl(businessId, o.id)} target="_blank" rel="noreferrer">
            Open the attached PDF: {o.file.name}
          </a>
        )}
        <h3 style={{ margin: 0 }}>Letter</h3>
        <OfferLetter text={o.letter} />
        {o.signature && (
          <div className="stack" style={{ gap: "0.5rem" }}>
            {o.signature.method === "drawn" && o.signature.drawing && <SignatureImage drawing={o.signature.drawing} name={o.signature.name} />}
            <p style={{ margin: 0 }}>
              Accepted and signed by <strong>{o.signature.name}</strong> on {longDate(o.signature.signedOn)}.
            </p>
            <button type="button" className="btn btn-secondary btn-block no-print" onClick={() => window.print()}>
              Print the signed offer
            </button>
          </div>
        )}
      </section>

      {o.status !== "withdrawn" && !o.packetId && (
        <section className="card stack no-print" aria-labelledby="offer-close">
          <h2 id="offer-close">Close this offer</h2>
          <p style={{ margin: 0 }}>{o.status === "accepted" ? `They already accepted, so talk with ${first} first. The signed copy is kept.` : "The link stops working and they can no longer accept."}</p>
          {open && !practice && (
            <label className="choice">
              <input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} />
              <span>Email {first} that the offer is closed</span>
            </label>
          )}
          <button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={close}>
            Close the offer
          </button>
        </section>
      )}

      {!o.signature && (
        <section className="card stack no-print" aria-labelledby="offer-delete">
          <h2 id="offer-delete">Delete this offer</h2>
          <p style={{ margin: 0 }}>It's gone for good, and {first} isn't told.</p>
          <button type="button" className="btn btn-danger btn-block" disabled={busy} onClick={() => void remove()}>
            Delete the offer
          </button>
        </section>
      )}
    </div>
  );
}
