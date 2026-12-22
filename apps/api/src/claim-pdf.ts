import PDFDocument from "pdfkit";
import { DIAGNOSIS_LETTERS, PAYER_KINDS, RELATIONSHIPS, claimSheets, claimTotal, cms1500Text, formatCents, formatDiagnosis, type ClaimPerson, type FullClaim } from "@sas/core";
import { pdfSafe } from "./invoice-pdf.js";

function build(title: string, margin: number, draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin, info: { Title: title } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    draw(doc);
    doc.end();
  });
}

// The form's grid: 10 characters and 6 lines to the inch, from its first line and column.
const LEFT = 20;
const TOP = 24;

/**
 * Only the typing, placed for the practice's own red CMS-1500 (02/12) forms. The form itself isn't drawn: insurers want
 * the original red one, and its design isn't ours to copy.
 */
export function claimFormPdf(f: FullClaim, nudge: { x: number; y: number }): Promise<Buffer> {
  return build("Claim form", 0, (doc) => {
    claimSheets(f).forEach((sheet, i) => {
      if (i) doc.addPage();
      doc.font("Courier").fontSize(12).fillColor("black");
      for (const t of cms1500Text(sheet)) doc.text(t.text, LEFT + (t.col - 1) * 7.2 + nudge.x * 0.72, TOP + (t.line - 1) * 12 + nudge.y * 0.72, { lineBreak: false });
    });
  });
}

const day = (d: string) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : "");
const person = (p: ClaimPerson) => [[p.lastName, p.firstName, p.middle].filter(Boolean).join(", "), day(p.dob), p.sex, [p.address, p.city, p.state, p.zip].filter(Boolean).join(", "), p.phone].filter(Boolean).join("; ");

/** Everything on the claim with its box numbers, to type into an insurer's website or keep. */
export function claimSummaryPdf(f: FullClaim): Promise<Buffer> {
  const { claim: c, policy: p, practice } = f;
  const first = practice.providers[c.lines[0]?.providerId ?? ""];
  const rows: Array<[string, string]> = [
    ["Send to", [f.payer.name, f.payer.address, [f.payer.city, f.payer.state, f.payer.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")],
    ["1. Type", PAYER_KINDS.find((k) => k.id === f.payer.kind)!.label],
    ["1a. Insured's ID", p.memberId || p.claimNumber],
    ["2, 3, 5. Client", person(f.patient)],
    ["6. Client is", RELATIONSHIPS.find((r) => r.id === p.relationship)!.label],
    ["4, 7, 11a. Insured", p.relationship === "self" ? "The client" : person(p.insured)],
    ["9. Other insurance", f.other ? [f.other.name, f.other.policy.memberId, f.other.policy.group].filter(Boolean).join(", ") : "None"],
    ["10. Because of", [c.work && "work", c.auto && `auto accident (${c.autoState})`, c.otherAccident && "other accident"].filter(Boolean).join(", ") || "None of these"],
    ["11. Group", p.group],
    ["11b. Claim number", p.claimNumber],
    ["11c. Plan", p.planName],
    ["12, 13. Signatures", c.signatureOnFile ? "On file" : "Not on file"],
    ["14. Started", day(c.onsetDate)],
    ["17. Referred by", [c.referringName, c.referringNpi && `NPI ${c.referringNpi}`].filter(Boolean).join(", ")],
    ["21. Diagnoses", c.diagnoses.map((d, i) => `${DIAGNOSIS_LETTERS[i]} ${formatDiagnosis(d)}`).join(", ")],
    ["22. Sent again", c.resubmission ? `${c.resubmission}, ${c.originalRef}` : ""],
    ["23. Authorization", c.authNumber],
    ...c.lines.map((l, i): [string, string] => [
      `24. Service ${i + 1}`,
      [day(l.date), `place ${l.place}`, [l.code, ...l.modifiers].join(" "), `diagnosis ${l.pointers}`, `${l.units} unit${l.units === 1 ? "" : "s"}`, formatCents(l.chargeCents), practice.providers[l.providerId]?.name, practice.providers[l.providerId]?.npi && `NPI ${practice.providers[l.providerId]!.npi}`].filter(Boolean).join(", "),
    ]),
    ["25. Tax ID", practice.taxId],
    ["26. Claim", f.number],
    ["27. Assignment", c.acceptAssignment ? "Accepted" : "Not accepted"],
    ["28. Total", formatCents(claimTotal(c))],
    ["29. Paid already", formatCents(f.paidCents)],
    ["31. Provider", first?.name ?? ""],
    ["32, 33. Practice", [practice.name, practice.address.replace(/\n/g, ", "), practice.phone, practice.npi && `NPI ${practice.npi}`].filter(Boolean).join(", ")],
  ];
  return build("Claim summary", 50, (doc) => {
    const width = doc.page.width - 100;
    doc.font("Helvetica-Bold").fontSize(16).text(pdfSafe(`Claim ${f.number}`), { width });
    doc.font("Helvetica").fontSize(10).text("What goes in each box of the CMS-1500 form. This is not a claim form; don't mail it to the insurer.", { width }).moveDown(0.8);
    for (const [label, value] of rows) {
      if (!value) continue;
      if (doc.y > doc.page.height - 90) doc.addPage();
      const top = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).text(label, 50, top, { width: 120 });
      doc.font("Helvetica").text(pdfSafe(value), 175, top, { width: width - 125 });
      doc.y = Math.max(doc.y, top + 12) + 5;
    }
  });
}
