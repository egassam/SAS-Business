import PDFDocument from "pdfkit";
import { INVOICE_PAYMENT_METHOD_LABELS, formatCents, formatInvoiceNumber, formatQuantity, ReachBy } from "@sas/core";
import type { InvoiceEmailData } from "./invoice-email.js";

export interface InvoicePdfData extends InvoiceEmailData {
  /** Draft invoices have no number yet; void ones say VOID. */
  state: "draft" | "sent" | "void";
  logo?: { bytes: Buffer; mime: string } | null;
  /** An estimate instead of an invoice: its number, the extras not chosen, the deposit, and who approved it. */
  estimate?: { number: string; extras: InvoiceEmailData["lines"]; depositCents: number; approved: string | null };
}

const BLUE = "#1d4ed8";
const TEXT = "#111827";
const MUTED = "#4b5563";
const LINE = "#d1d5db";

/**
 * The built-in PDF fonts only have Western European characters (Windows-1252).
 * Emoji are left out; anything else (other alphabets) becomes "?" rather than garbage.
 */
const WIN1252_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
export function pdfSafe(text: string): string {
  return [...text.normalize("NFC").replace(/\p{Extended_Pictographic}|[\u{FE0F}\u{200D}]/gu, "").replace(/ +\n/g, "\n").replace(/ +$/, "")].map((c) => (c === "\n" || (c >= " " && c <= "ÿ" && !(c >= "\u007f" && c <= "\u009f")) || WIN1252_EXTRA.has(c) ? c : "?")).join("");
}

const dateText = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));
const dayText = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** The invoice as a US Letter PDF: what the client sees (never private notes). */
export function invoicePdf(v: InvoicePdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const est = v.estimate;
    const word = est ? "Estimate" : "Invoice";
    const no = est ? est.number : v.state === "draft" ? "Draft" : formatInvoiceNumber(v.number);
    const doc = new PDFDocument({ size: "LETTER", margin: 50, info: { Title: `${word} ${no} from ${pdfSafe(v.business)}`, Author: pdfSafe(v.business) } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;
    const bottom = doc.page.height - 50;
    const t = (s: string) => pdfSafe(s);

    // ---- Header: the business on the left, INVOICE and its dates on the right ----
    let y = 50;
    if (v.logo && (v.logo.mime === "image/png" || v.logo.mime === "image/jpeg")) {
      try {
        doc.image(v.logo.bytes, left, y, { fit: [150, 56] });
        y += 64;
      } catch {
        /* a logo that can't be read is left out */
      }
    }
    doc.fillColor(TEXT).font("Helvetica-Bold").fontSize(15).text(t(v.business), left, y, { width: width / 2 });
    y = doc.y + 2;
    if (v.from) {
      doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(t(v.from), left, y, { width: width / 2 });
      y = doc.y;
    }
    const leftBottom = y;

    const metaX = left + width / 2 + 40;
    const metaW = right - metaX;
    doc.font("Helvetica-Bold").fontSize(26).fillColor(v.state === "void" ? "#b91c1c" : BLUE).text(v.state === "void" ? "VOID" : word.toUpperCase(), metaX, 50, { width: metaW, align: "right" });
    let my = doc.y + 6;
    const meta: Array<[string, string]> = [
      [word, no],
      ["Date", dateText(v.invoiceDate)],
      [est ? "Good through" : "Due", v.termsDays === 0 ? "On receipt" : dateText(v.dueDate)],
    ];
    for (const [label, value] of meta) {
      doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(label, metaX, my, { width: metaW / 2 });
      doc.font("Helvetica-Bold").fillColor(TEXT).text(value, metaX + metaW / 2, my, { width: metaW / 2, align: "right" });
      my += 16;
    }
    doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(est ? "Total" : "Amount due", metaX, my, { width: metaW / 2 });
    doc.font("Helvetica-Bold").fontSize(12).fillColor(TEXT).text(formatCents(v.state === "draft" ? v.totalCents : v.balanceCents), metaX + metaW / 2, my - 1, { width: metaW / 2, align: "right" });
    my += 18;

    // ---- Bill to ----
    y = Math.max(leftBottom, my) + 22;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED).text(est ? "FOR" : "BILL TO", left, y, { characterSpacing: 0.8 });
    doc.font("Helvetica-Bold").fontSize(11).fillColor(TEXT).text(t(v.clientName), left, doc.y + 3, { width: width / 2 });
    if (v.billTo) doc.font("Helvetica").fontSize(10).text(t(v.billTo), left, doc.y + 1, { width: width / 2 });
    let who = doc.y;
    // ---- Where the work is done, beside it ----
    if (v.workAddress) {
      doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED).text("WHERE THE WORK IS DONE", metaX, y, { characterSpacing: 0.8 });
      doc.font("Helvetica").fontSize(10).fillColor(TEXT).text(t(v.workAddress), metaX, doc.y + 3, { width: metaW });
      who = Math.max(who, doc.y);
    }
    y = who + 22;

    // ---- Lines ----
    const col = { date: left, service: left + 78, qty: right - 190, rate: right - 135, amount: right - 70 };
    const serviceW = col.qty - col.service - 10;
    const header = () => {
      doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED);
      doc.text("DATE", col.date, y, { characterSpacing: 0.5 });
      doc.text("SERVICE", col.service, y, { characterSpacing: 0.5 });
      doc.text("QTY", col.qty, y, { width: 45, align: "right", characterSpacing: 0.5 });
      doc.text("RATE", col.rate, y, { width: 60, align: "right", characterSpacing: 0.5 });
      doc.text("AMOUNT", col.amount, y, { width: 70, align: "right", characterSpacing: 0.5 });
      y += 15;
      doc.moveTo(left, y).lineTo(right, y).lineWidth(1).strokeColor(TEXT).stroke();
      y += 8;
    };
    const row = (l: InvoicePdfData["lines"][number]) => {
      doc.font("Helvetica").fontSize(10);
      const h = Math.max(doc.heightOfString(t(l.description), { width: serviceW }), 12);
      if (y + h + 10 > bottom - 40) {
        doc.addPage();
        y = 50;
        header();
      }
      doc.fillColor(TEXT).font("Helvetica").fontSize(10);
      doc.text(l.serviceDate ? dayText(l.serviceDate) : "", col.date, y, { width: 74 });
      doc.text(t(l.description), col.service, y, { width: serviceW });
      doc.text(formatQuantity(l.quantityHundredths), col.qty, y, { width: 45, align: "right" });
      doc.text(formatCents(l.unitCents), col.rate, y, { width: 60, align: "right" });
      doc.text(formatCents(l.amountCents), col.amount, y, { width: 70, align: "right" });
      y += h + 8;
      doc.moveTo(left, y - 3).lineTo(right, y - 3).lineWidth(0.5).strokeColor(LINE).stroke();
      y += 4;
    };
    header();
    v.lines.forEach(row);

    // ---- Totals ----
    const rows: Array<[string, string, boolean]> = [
      ...(v.taxCents ? ([["Subtotal", formatCents(v.subtotalCents), false], [`Sales tax (${(v.taxRateBps / 100).toFixed(2)}%)`, formatCents(v.taxCents), false]] as Array<[string, string, boolean]>) : []),
      ["Total", formatCents(v.totalCents), !!est],
      ...v.payments.map((p): [string, string, boolean] => [`Paid ${dateText(p.date)} (${INVOICE_PAYMENT_METHOD_LABELS[p.method]})`, `-${formatCents(p.amountCents)}`, false]),
      ...(est ? (est.depositCents ? ([["Deposit to start", formatCents(est.depositCents), false]] as Array<[string, string, boolean]>) : []) : ([["Amount due", formatCents(v.state === "draft" ? v.totalCents : v.balanceCents), true]] as Array<[string, string, boolean]>)),
    ];
    if (y + rows.length * 18 + 20 > bottom) {
      doc.addPage();
      y = 50;
    }
    y += 6;
    const tx = right - 260;
    for (const [label, value, strong] of rows) {
      if (strong) {
        doc.moveTo(tx, y).lineTo(right, y).lineWidth(1).strokeColor(TEXT).stroke();
        y += 6;
      }
      doc.font(strong ? "Helvetica-Bold" : "Helvetica").fontSize(strong ? 13 : 10).fillColor(TEXT);
      doc.text(label, tx, y, { width: 170 });
      doc.text(value, tx + 170, y, { width: 90, align: "right" });
      y += strong ? 20 : 16;
    }

    // ---- Message, how to pay, footer ----
    const block = (title: string | null, body: string) => {
      doc.font("Helvetica").fontSize(10);
      const h = doc.heightOfString(t(body), { width }) + (title ? 16 : 0);
      if (y + h > bottom) {
        doc.addPage();
        y = 50;
      }
      if (title) {
        doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED).text(title, left, y, { characterSpacing: 0.8 });
        y = doc.y + 3;
      }
      doc.font("Helvetica").fontSize(10).fillColor(TEXT).text(t(body), left, y, { width });
      y = doc.y + 16;
    };
    y += 12;
    if (est?.extras.length) {
      if (y + 60 > bottom) {
        doc.addPage();
        y = 50;
      }
      doc.font("Helvetica-Bold").fontSize(11).fillColor(TEXT).text("Optional extras (not in the total)", left, y, { width });
      y = doc.y + 8;
      header();
      est.extras.forEach(row);
      y += 8;
    }
    if (est?.approved) block(null, est.approved);
    if (v.note) block(null, v.note);
    if (v.howToPay) block("HOW TO PAY", v.howToPay);
    const foot = [v.footer, v.phone ? `Questions? ${ReachBy(v.phoneVia, v.phone)}.` : ""].filter(Boolean).join("  ·  ");
    if (foot) {
      doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(t(foot), left, Math.min(Math.max(y, bottom - 24), bottom - 14), { width, align: "center" });
    }
    doc.end();
  });
}
