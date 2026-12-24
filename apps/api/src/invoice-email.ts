import { INVOICE_PAYMENT_METHOD_LABELS, formatCents, formatInvoiceNumber, formatQuantity, type InvoicePaymentMethod, ReachBy } from "@sas/core";
import { longDate } from "./email.js";
import { portalHtml, portalText } from "./portal-link.js";

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));
const lines = (v: string) => esc(v).replace(/\n/g, "<br>");

export interface InvoiceEmailData {
  business: string;
  phone: string | null;
  phoneVia?: string | null;
  from: string;
  howToPay: string;
  footer: string;
  number: number;
  invoiceDate: string;
  dueDate: string;
  termsDays: number;
  clientName: string;
  billTo: string;
  workAddress?: string;
  note: string;
  lines: Array<{ serviceDate?: string | null; description: string; quantityHundredths: number; unitCents: number; amountCents: number }>;
  subtotalCents: number;
  taxCents: number;
  taxRateBps: number;
  totalCents: number;
  payments: Array<{ date: string; method: InvoicePaymentMethod; amountCents: number }>;
  balanceCents: number;
}

/**
 * The invoice as an email to the client it is billed to: everything on the printed
 * invoice. The wording comes from the business; nothing about health is added.
 */
export function invoiceEmail(v: InvoiceEmailData, reminder?: { daysPastDue: number }, payUrl?: string | null, surchargeNotice?: string | null, portalLink?: string | null): { subject: string; text: string; html: string } {
  const pay = payUrl && v.balanceCents > 0 ? payUrl : null;
  // Told in advance, with the card link (card rules): the credit card surcharge, if the business adds one.
  const surcharge = pay && surchargeNotice ? surchargeNotice : null;
  const no = formatInvoiceNumber(v.number);
  const late = reminder ? (reminder.daysPastDue > 0 ? `${reminder.daysPastDue} ${reminder.daysPastDue === 1 ? "day" : "days"} past due` : "a reminder") : "";
  const intro = reminder
    ? reminder.daysPastDue > 0
      ? `A friendly reminder: invoice ${no} was due ${longDate(v.dueDate)} and ${formatCents(v.balanceCents)} is still open. If you have already paid, thank you, and please ignore this email.`
      : `A friendly reminder about invoice ${no}: ${formatCents(v.balanceCents)} is open. If you have already paid, thank you, and please ignore this email.`
    : "";
  const due = v.termsDays === 0 ? "Due on receipt" : `Due ${longDate(v.dueDate)}`;
  const paid = v.payments.reduce((t, p) => t + p.amountCents, 0);
  const subject = reminder
    ? `Reminder: invoice ${no} from ${v.business}, ${formatCents(v.balanceCents)} ${reminder.daysPastDue > 0 ? `(${late})` : "due"}`
    : `Invoice ${no} from ${v.business}: ${formatCents(v.balanceCents)} ${v.balanceCents > 0 ? "due" : "(paid)"}`;
  const text = [
    `Invoice ${no} from ${v.business}`,
    v.from,
    ...(intro ? ["", intro] : []),
    "",
    `The invoice is attached as a PDF (${no}.pdf).`,
    "",
    `Bill to: ${v.clientName}${v.billTo ? `\n${v.billTo}` : ""}`,
    ...(v.workAddress ? [`Where the work is done: ${v.workAddress}`] : []),
    `Invoice date: ${longDate(v.invoiceDate)}`,
    due,
    "",
    ...v.lines.map((l) => `${l.serviceDate ? `${shortDate(l.serviceDate)}  ` : ""}${l.description}  ${formatQuantity(l.quantityHundredths)} x ${formatCents(l.unitCents)} = ${formatCents(l.amountCents)}`),
    "",
    ...(v.taxCents ? [`Subtotal: ${formatCents(v.subtotalCents)}`, `Sales tax: ${formatCents(v.taxCents)}`] : []),
    `Total: ${formatCents(v.totalCents)}`,
    ...(paid ? [`Paid: ${formatCents(paid)}`] : []),
    `Amount due: ${formatCents(v.balanceCents)}`,
    ...(pay ? ["", `Pay by card online: ${pay}`] : []),
    ...(surcharge ? [surcharge] : []),
    ...(v.note ? ["", v.note] : []),
    ...(v.howToPay ? ["", "How to pay:", v.howToPay] : []),
    ...(v.footer ? ["", v.footer] : []),
    ...(v.phone ? ["", `Questions? ${ReachBy(v.phoneVia, v.phone)}.`] : []),
    ...(portalLink ? ["", portalText(portalLink)] : []),
  ]
    .filter((l) => l !== undefined)
    .join("\n");
  const cell = "padding:8px;border-bottom:1px solid #e5e7eb;text-align:left";
  const num = `${cell};text-align:right;white-space:nowrap`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:640px;margin:0 auto">
<h1 style="font-size:1.4rem;margin:0 0 4px">${esc(v.business)}</h1>
${v.from ? `<p style="margin:0 0 16px;color:#4b5563">${lines(v.from)}</p>` : ""}
${intro ? `<p style="margin:16px 0;padding:12px;border-left:4px solid #b45309;background:#fffbeb">${esc(intro)}</p>` : ""}
<h2 style="font-size:1.2rem;margin:16px 0 4px">Invoice ${esc(no)}</h2>
<p style="margin:0 0 8px;color:#4b5563">The invoice is attached as a PDF (${esc(no)}.pdf).</p>
<p style="margin:0">Invoice date: ${esc(longDate(v.invoiceDate))}<br><strong>${esc(due)}</strong></p>
<p style="margin:16px 0"><strong>Bill to</strong><br>${esc(v.clientName)}${v.billTo ? `<br>${lines(v.billTo)}` : ""}</p>${v.workAddress ? `
<p style="margin:16px 0"><strong>Where the work is done</strong><br>${lines(v.workAddress)}</p>` : ""}
<table style="width:100%;border-collapse:collapse;font-size:0.95rem">
<thead><tr><th style="${cell}">Date</th><th style="${cell}">Service</th><th style="${num}">Qty</th><th style="${num}">Rate</th><th style="${num}">Amount</th></tr></thead>
<tbody>${v.lines
    .map((l) => `<tr><td style="${cell};white-space:nowrap">${l.serviceDate ? esc(shortDate(l.serviceDate)) : ""}</td><td style="${cell}">${lines(l.description)}</td><td style="${num}">${formatQuantity(l.quantityHundredths)}</td><td style="${num}">${formatCents(l.unitCents)}</td><td style="${num}">${formatCents(l.amountCents)}</td></tr>`)
    .join("")}</tbody>
</table>
<table style="margin:12px 0 0 auto;font-size:0.95rem">
${v.taxCents ? `<tr><td style="padding:4px 12px">Subtotal</td><td style="text-align:right">${formatCents(v.subtotalCents)}</td></tr><tr><td style="padding:4px 12px">Sales tax</td><td style="text-align:right">${formatCents(v.taxCents)}</td></tr>` : ""}
<tr><td style="padding:4px 12px">Total</td><td style="text-align:right">${formatCents(v.totalCents)}</td></tr>
${v.payments.map((p) => `<tr><td style="padding:4px 12px">Paid ${esc(longDate(p.date))} (${esc(INVOICE_PAYMENT_METHOD_LABELS[p.method])})</td><td style="text-align:right">-${formatCents(p.amountCents)}</td></tr>`).join("")}
<tr><td style="padding:8px 12px;font-weight:bold;font-size:1.1rem">Amount due</td><td style="text-align:right;font-weight:bold;font-size:1.1rem">${formatCents(v.balanceCents)}</td></tr>
</table>
${pay ? `<p style="margin:20px 0"><a href="${esc(pay)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">Pay ${formatCents(v.balanceCents)} by card</a></p><p style="margin:0 0 16px;color:#4b5563;font-size:0.9rem">Paid securely through Stripe. Or open this link: ${esc(pay)}</p>` : ""}
${surcharge ? `<p style="margin:0 0 16px;color:#4b5563;font-size:0.9rem">${esc(surcharge)}</p>` : ""}
${v.note ? `<p style="margin:16px 0">${lines(v.note)}</p>` : ""}
${v.howToPay ? `<h3 style="font-size:1rem;margin:16px 0 4px">How to pay</h3><p style="margin:0">${lines(v.howToPay)}</p>` : ""}
${v.footer ? `<p style="margin:16px 0;color:#4b5563">${lines(v.footer)}</p>` : ""}
${v.phone ? `<p style="margin:16px 0;color:#4b5563">Questions? ${esc(ReachBy(v.phoneVia, v.phone))}.</p>` : ""}
${portalLink ? portalHtml(portalLink, esc) : ""}
</div>`;
  return { subject, text, html };
}
