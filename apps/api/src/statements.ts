import PDFDocument from "pdfkit";
import { formatCents, type HealthHistory } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

type Q = { query: Db["query"] };
import { storedName } from "./encrypt-names.js";
import { pdfSafe } from "./invoice-pdf.js";
import { receiptDate } from "./receipt-pdf.js";

/**
 * A client's statement for insurance (a superbill; owner, 2026-12-14): their services in a date range,
 * with what they paid (after discounts, less refunds), the provider for each, the business's tax ID and
 * NPI, and the client's date of birth. Services only: products, tips, gift certificates, packages sold,
 * fees and surcharges are left off.
 */
export interface Statement {
  business: { name: string; address: string; phone: string; taxId: string; npi: string };
  client: { name: string; dateOfBirth: string };
  from: string;
  to: string;
  lines: Array<{ date: string; service: string; provider: string; providerLicense: string; providerNpi: string; amountCents: number; note: string }>;
  totalCents: number;
}

/** Splits `total` over `weights` (whole cents; the last share takes any leftover cent). */
function split(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total === 0) return weights.map(() => 0);
  let left = total;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return left;
    const share = Math.round((total * w) / sum);
    left -= share;
    return share;
  });
}

const NOTE: Record<string, string> = {
  package: "Paid with a prepaid package",
  gift: "Paid with a gift certificate",
  credit: "Paid with account credit",
};

export async function buildStatement(db: Q, crypto: FieldCrypto, businessId: string, clientId: string, from: string, to: string): Promise<Statement> {
  const dec = (v: string | null | undefined) => (v ? crypto.decrypt(v) : "");
  const b = (
    await db.query(
      "SELECT COALESCE(display_name, name) AS name, invoice_from_enc, contact_phone, statement_tax_id_enc, statement_npi FROM businesses WHERE id = $1",
      [businessId],
    )
  ).rows[0];
  const c = (await db.query("SELECT name_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId, businessId])).rows[0];
  // Date of birth: from the client's latest signed health history or training form.
  const hh = (await db.query("SELECT content_enc FROM intake_forms WHERE client_id = $1 AND business_id = $2 AND kind IN ('health_history','training') ORDER BY signed_at DESC LIMIT 1", [clientId, businessId])).rows[0];
  const dob = hh ? ((JSON.parse(crypto.decrypt(hh.content_enc)) as HealthHistory).dateOfBirth ?? "") : "";

  const providers = new Map<string, { name: string; license: string; npi: string }>();
  const provider = async (userId: string | null) => {
    if (!userId) return { name: "", license: "", npi: "" };
    if (!providers.has(userId)) {
      const p = (
        await db.query("SELECT u.name_enc, m.license_number, m.provider_npi, m.role FROM users u LEFT JOIN memberships m ON m.user_id = u.id AND m.business_id = $2 WHERE u.id = $1", [userId, businessId])
      ).rows[0];
      // The front desk or a bookkeeper who rang up a sale is not the provider.
      const isProvider = p && p.role && !["front_desk", "bookkeeper", "accountant"].includes(p.role);
      providers.set(userId, isProvider ? { name: dec(p.name_enc), license: p.license_number ?? "", npi: p.provider_npi ?? "" } : { name: "", license: "", npi: "" });
    }
    return providers.get(userId)!;
  };

  const lines: Statement["lines"] = [];
  const sales = (
    await db.query<{ id: string; service_date: string; order_discount_cents: number; tax_cents: number; tip_cents: number; total_cents: number; staff: string | null; created_by: string }>(
      `SELECT s.id, COALESCE(s.visit_date, s.sale_date) AS service_date, s.order_discount_cents, s.tax_cents, s.tip_cents, s.total_cents, a.staff_user_id AS staff, s.created_by
         FROM sales s LEFT JOIN appointments a ON a.id = s.appointment_id
        WHERE s.business_id = $1 AND s.client_id = $2 AND COALESCE(s.visit_date, s.sale_date) BETWEEN $3 AND $4
        ORDER BY COALESCE(s.visit_date, s.sale_date), s.created_at`,
      [businessId, clientId, from, to],
    )
  ).rows;
  for (const s of sales) {
    const all = (await db.query("SELECT kind, name_enc, unit_cents, quantity, discount_cents, taxable FROM sale_lines WHERE sale_id = $1 ORDER BY position", [s.id])).rows;
    if (!all.some((l) => l.kind === "service")) continue;
    // What each line cost after its own discount, then its share of the order discount and tax.
    const gross = all.map((l) => (l.kind === "surcharge" ? 0 : Math.max(0, l.unit_cents * l.quantity - (l.discount_cents ?? 0))));
    const orderOff = split(s.order_discount_cents, gross);
    const net = gross.map((g, i) => g - orderOff[i]!);
    const tax = split(s.tax_cents, net.map((n, i) => (all[i].taxable ? n : 0)));
    const paid = net.map((n, i) => n + tax[i]!);
    // Refunds come off in proportion to what each line was (tips aside).
    const refunded = Number((await db.query("SELECT COALESCE(SUM(amount_cents), 0) AS r FROM sale_refunds WHERE sale_id = $1", [s.id])).rows[0].r);
    const back = split(Math.min(refunded, s.total_cents - s.tip_cents), paid);
    const methods = (await db.query<{ method: string }>("SELECT DISTINCT method FROM sale_payments WHERE sale_id = $1", [s.id])).rows.map((r) => r.method);
    const note = methods.map((m) => NOTE[m]).filter(Boolean).join("; ");
    const who = await provider(s.staff ?? s.created_by);
    all.forEach((l, i) => {
      if (l.kind !== "service") return;
      const amount = Math.max(0, paid[i]! - back[i]!);
      lines.push({
        date: s.service_date, service: storedName(crypto, l) + (l.quantity > 1 ? ` x ${l.quantity}` : ""), provider: who.name, providerLicense: who.license, providerNpi: who.npi,
        amountCents: amount, note: [note, back[i] ? `${formatCents(back[i]!)} refunded` : ""].filter(Boolean).join("; "),
      });
    });
  }

  // Invoiced visits (monthly billing): each line in proportion to what has been paid on the invoice.
  const invoices = (
    await db.query<{ id: string; invoice_date: string; total_cents: number; paid: string }>(
      `SELECT i.id, i.invoice_date, i.total_cents, COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0) AS paid
         FROM invoices i WHERE i.business_id = $1 AND i.client_id = $2 AND i.state = 'sent' AND i.invoice_date BETWEEN $3 AND $4 ORDER BY i.invoice_date`,
      [businessId, clientId, from, to],
    )
  ).rows;
  for (const inv of invoices) {
    const paidCents = Math.min(Number(inv.paid), inv.total_cents);
    if (paidCents <= 0) continue;
    const il = (await db.query("SELECT description_enc, amount_cents FROM invoice_lines WHERE invoice_id = $1 ORDER BY position", [inv.id])).rows;
    const shares = split(paidCents, il.map((l) => l.amount_cents));
    il.forEach((l, i) => {
      if (shares[i]! > 0) lines.push({ date: inv.invoice_date, service: crypto.decrypt(l.description_enc), provider: "", providerLicense: "", providerNpi: "", amountCents: shares[i]!, note: paidCents < inv.total_cents ? "Paid in part on an invoice" : "Paid on an invoice" });
    });
  }
  lines.sort((a, z) => a.date.localeCompare(z.date));

  return {
    business: { name: b.name, address: dec(b.invoice_from_enc), phone: b.contact_phone ?? "", taxId: dec(b.statement_tax_id_enc), npi: b.statement_npi ?? "" },
    client: { name: dec(c.name_enc), dateOfBirth: dob },
    from,
    to,
    lines,
    totalCents: lines.reduce((t, l) => t + l.amountCents, 0),
  };
}

export const statementFileName = (s: Pick<Statement, "from" | "to">) => `statement-${s.from}-to-${s.to}.pdf`;

/** The statement as a US Letter PDF. */
export function statementPdf(s: Statement, logo?: { bytes: Buffer; mime: string } | null): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const t = pdfSafe;
    const doc = new PDFDocument({ size: "LETTER", margin: 50, info: { Title: `Statement from ${t(s.business.name)}`, Author: t(s.business.name) } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;
    let y = 50;
    if (logo && (logo.mime === "image/png" || logo.mime === "image/jpeg")) {
      try {
        doc.image(logo.bytes, left, y, { fit: [150, 56] });
        y += 64;
      } catch {
        /* a logo that can't be read is left out */
      }
    }
    doc.fillColor("#111827").font("Helvetica-Bold").fontSize(16).text(t(s.business.name), left, y, { width });
    doc.font("Helvetica").fontSize(10).fillColor("#374151");
    if (s.business.address) doc.text(t(s.business.address), { width });
    if (s.business.phone) doc.text(t(s.business.phone), { width });
    if (s.business.taxId) doc.text(t(`Tax ID: ${s.business.taxId}`), { width });
    if (s.business.npi) doc.text(`NPI: ${s.business.npi}`, { width });
    doc.moveDown(0.8).font("Helvetica-Bold").fontSize(13).fillColor("#111827").text("Statement for insurance", { width });
    doc.font("Helvetica").fontSize(10.5).fillColor("#111827");
    doc.text(t(`Client: ${s.client.name}`), { width });
    if (s.client.dateOfBirth) doc.text(`Date of birth: ${receiptDate(s.client.dateOfBirth)}`, { width });
    doc.text(`Dates of service: ${receiptDate(s.from)} to ${receiptDate(s.to)}`, { width });
    doc.moveDown(0.8);
    const cols = { date: left, service: left + 80, provider: left + 260, amount: right - 80 };
    const header = () => {
      const top = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#111827");
      doc.text("Date", cols.date, top, { width: 75 });
      doc.text("Service", cols.service, top, { width: 175 });
      doc.text("Provider", cols.provider, top, { width: cols.amount - cols.provider - 10 });
      doc.text("Paid", cols.amount, top, { width: 80, align: "right" });
      doc.y = top + 16;
      doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor("#9ca3af").stroke();
      doc.y += 4;
    };
    header();
    for (const l of s.lines) {
      if (doc.y > doc.page.height - 110) {
        doc.addPage();
        header();
      }
      const top = doc.y;
      doc.font("Helvetica").fontSize(10).fillColor("#111827");
      doc.text(receiptDate(l.date), cols.date, top, { width: 75 });
      doc.text(t(l.service), cols.service, top, { width: 175 });
      const afterService = doc.y;
      const prov = [l.provider, l.providerLicense && `License ${l.providerLicense}`, l.providerNpi && `NPI ${l.providerNpi}`].filter(Boolean).join("\n");
      doc.text(t(prov || "-"), cols.provider, top, { width: cols.amount - cols.provider - 10 });
      const afterProvider = doc.y;
      doc.text(formatCents(l.amountCents), cols.amount, top, { width: 80, align: "right" });
      doc.y = Math.max(afterService, afterProvider, doc.y);
      if (l.note) doc.font("Helvetica-Oblique").fontSize(9).fillColor("#4b5563").text(t(l.note), cols.service, doc.y, { width: cols.amount - cols.service - 10 });
      doc.y += 6;
    }
    if (!s.lines.length) doc.font("Helvetica").fontSize(10).text("No services in these dates.", left, doc.y, { width });
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor("#9ca3af").stroke();
    doc.y += 6;
    const top = doc.y;
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111827").text("Total paid", left, top, { width: width - 90 });
    doc.text(formatCents(s.totalCents), right - 90, top, { width: 90, align: "right" });
    doc.moveDown(1.2).font("Helvetica").fontSize(9).fillColor("#4b5563").text(t(`Amounts are what was paid, after discounts and less any refunds. Prepared by ${s.business.name}.`), left, doc.y, { width });
    doc.end();
  });
}
