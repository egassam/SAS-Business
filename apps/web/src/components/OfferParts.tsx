import { useState } from "react";
import { longDate } from "../lib/dates";

/** An offer's terms, as rows. Used by the owner's screens and the page the offer opens on. */
export function OfferRows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="stack" style={{ margin: 0, gap: "0.6rem" }}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt className="hint">{k}</dt>
          <dd className="pre-line" style={{ margin: 0 }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function OfferLetter({ text }: { text: string }) {
  return (
    <div className="consent-text">
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

/** Questions and answers, oldest first. */
export function OfferMessages({ messages, them, us }: { messages: Array<{ fromThem: boolean; text: string; at: string }>; them: string; us: string }) {
  return (
    <ul className="stack" style={{ margin: 0, padding: 0, listStyle: "none" }}>
      {messages.map((m, i) => (
        <li key={i}>
          <strong>{m.fromThem ? them : us}</strong> <span className="hint">{new Date(m.at).toLocaleDateString("en-US", { month: "long", day: "numeric" })}</span>
          <p className="pre-line" style={{ margin: 0 }}>{m.text}</p>
        </li>
      ))}
    </ul>
  );
}

/** The private link, to copy and send by hand. */
export function OfferLinkBox({ url, name, replyBy }: { url: string; name: string; replyBy: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("Link copied.");
    } catch {
      setCopied("Select the link and copy it.");
    }
  }
  return (
    <div className="stack">
      <label htmlFor="offer-link" style={{ overflowWrap: "anywhere" }}>
        Link for {name}
      </label>
      <input id="offer-link" readOnly value={url} onFocus={(e) => e.target.select()} />
      <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={copy}>
        Copy link
      </button>
      {copied && <p role="status">{copied}</p>}
      <p className="hint" style={{ margin: 0 }}>They can answer until {longDate(replyBy)}. Anyone with the link can answer the offer, so send it only to them.</p>
    </div>
  );
}
