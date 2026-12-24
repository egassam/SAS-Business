import type { HipaaAgreementDoc } from "@sas/core";
import type { SignedAgreement } from "../lib/hipaa-agreement";

/** The HIPAA agreement's wording, with its numbered sections and lettered points; `level` is the sections' heading level. */
export function HipaaAgreementText({ doc, level = 2 }: { doc: HipaaAgreementDoc; level?: 2 | 3 | 4 }) {
  const H = `h${level}` as "h2" | "h3" | "h4";
  return (
    <div className="consent-text">
      <p>{doc.intro}</p>
      {doc.sections.map((s, i) => (
        <section key={s.title}>
          <H style={{ fontSize: "1.05rem" }}>
            {i + 1}. {s.title}
          </H>
          {s.text && <p>{s.text}</p>}
          {s.points && (
            <ol type="a">
              {s.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}

/** Who signed for each side, and when. */
export function HipaaAgreementSignatures({ s }: { s: SignedAgreement }) {
  return (
    <dl className="totals">
      <dt>For us</dt>
      <dd>
        {s.us.signer}, {s.us.title}, {s.us.company}
      </dd>
      <dt>For Customer</dt>
      <dd>
        {s.name}, {s.title}, {s.customer}
      </dd>
      <dt>Signed electronically</dt>
      <dd>{new Date(s.at).toLocaleString()}</dd>
    </dl>
  );
}
