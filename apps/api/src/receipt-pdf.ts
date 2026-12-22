import PDFDocument from "pdfkit";
import { PAYMENT_METHOD_LABELS, formatCents, onlineTypeLabel, type PaymentMethod } from "@sas/core";
import { pdfSafe } from "./invoice-pdf.js";

/** A receipt as the client sees it in their portal (owner, 2026-12-13): what they bought and paid, nothing else. */
export interface ClientReceipt {
  id: string;
  number: number;
  date: string;
  business: string;
  clientName: string;
  lines: Array<{ name: string; quantity: number; amountCents: number; surcharge: boolean }>;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  taxRateBps: number;
  tipCents: number;
  totalCents: number;
  payments: Array<{ method: string; amountCents: number; /** For a payment made online: card, us_bank_account or cashapp. */ onlineType?: string | null }>;
  refunds: Array<{ date: string; amountCents: number }>;
}

export const paymentLabel = (m: string, onlineType?: string | null) => (m === "card_online" ? onlineTypeLabel(onlineType) : (PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? "Other"));
export const receiptDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
export const receiptFileName = (r: Pick<ClientReceipt, "number">) => `receipt-${r.number}.pdf`;

/** The receipt as a US Letter PDF. */
export function receiptPdf(r: ClientReceipt, logo?: { bytes: Buffer; mime: string } | null): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 50, info: { Title: `Receipt ${r.number} from ${pdfSafe(r.business)}`, Author: pdfSafe(r.business) } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;
    const t = pdfSafe;
    let y = 50;
    if (logo && (logo.mime === "image/png" || logo.mime === "image/jpeg")) {
      try {
        doc.image(logo.bytes, left, y, { fit: [150, 56] });
        y += 64;
      } catch {
        /* a logo that can't be read is left out */
      }
    }
    doc.fillColor("#111827").font("Helvetica-Bold").fontSize(16).text(t(r.business), left, y, { width });
    doc.moveDown(0.3).font("Helvetica").fontSize(11).fillColor("#4b5563").text(`Receipt #${r.number} · ${receiptDate(r.date)}`, { width });
    if (r.clientName) doc.text(t(`For ${r.clientName}`), { width });
    doc.moveDown(1);
    const row = (label: string, amount: string, bold = false) => {
      const top = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(11).fillColor("#111827").text(t(label), left, top, { width: width - 110 });
      const after = doc.y;
      doc.text(amount, right - 100, top, { width: 100, align: "right" });
      doc.y = Math.max(after, doc.y) + 4;
    };
    for (const l of r.lines.filter((x) => !x.surcharge)) row(`${l.name}${l.quantity > 1 ? ` x ${l.quantity}` : ""}`, formatCents(l.amountCents));
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor("#d1d5db").stroke();
    doc.y += 6;
    row("Subtotal", formatCents(r.subtotalCents));
    if (r.discountCents) row("Discount", `-${formatCents(r.discountCents)}`);
    if (r.taxCents) row(`Tax (${(r.taxRateBps / 100).toFixed(2)}%)`, formatCents(r.taxCents));
    if (r.tipCents) row("Tip", formatCents(r.tipCents));
    for (const l of r.lines.filter((x) => x.surcharge)) row(l.name, formatCents(l.amountCents));
    row("Total", formatCents(r.totalCents), true);
    doc.moveDown(0.5);
    for (const p of r.payments) row(`Paid: ${paymentLabel(p.method, p.onlineType)}`, formatCents(p.amountCents));
    for (const f of r.refunds) row(`Refunded ${receiptDate(f.date)}`, `-${formatCents(f.amountCents)}`);
    doc.moveDown(1).font("Helvetica").fontSize(10).fillColor("#4b5563").text(t(`Thank you. ${r.business}`), left, doc.y, { width });
    doc.end();
  });
}
