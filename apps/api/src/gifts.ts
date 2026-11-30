import { GIFT_DESIGNS, formatCents, redactPhi } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The certificate as an email: who it is for, from whom, the amount, the message and the code. */
export function giftEmail(g: { business: string; phone: string | null; recipient: string; from: string; message: string; cents: number; code: string; design: string }) {
  const accent = GIFT_DESIGNS.find((d) => d.id === g.design)?.accent ?? "#1d4ed8";
  const amount = formatCents(g.cents);
  const subject = `${g.from} sent you a ${amount} gift certificate for ${g.business}`;
  const how = g.phone ? `To book, call ${g.phone} and mention your gift certificate.` : "Mention your gift certificate when you book.";
  const text = [
    `Hi ${g.recipient},`,
    "",
    `${g.from} sent you a gift certificate for ${amount} at ${g.business}.`,
    ...(g.message ? ["", `"${g.message}"`] : []),
    "",
    `Your code: ${g.code}`,
    how,
    "This certificate does not expire.",
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;max-width:32rem;margin:auto;border:3px solid ${accent};border-radius:16px;padding:24px;text-align:center">
<p style="margin:0;color:${accent};font-weight:700;letter-spacing:.08em;text-transform:uppercase">Gift certificate</p>
<h1 style="margin:8px 0">${esc(g.business)}</h1>
<p style="font-size:2rem;font-weight:800;margin:8px 0;color:${accent}">${esc(amount)}</p>
<p>For <strong>${esc(g.recipient)}</strong><br>From <strong>${esc(g.from)}</strong></p>
${g.message ? `<p style="font-style:italic">“${esc(g.message)}”</p>` : ""}
<p style="font-size:1.25rem;letter-spacing:.12em;font-weight:700;background:#f5f7fa;padding:8px;border-radius:8px">${esc(g.code)}</p>
<p>${esc(how)}<br>This certificate does not expire.</p></div>`;
  return { subject, text, html };
}

/** Emails one certificate to its recipient. Returns false when it cannot be sent. */
export async function sendGiftEmail(db: Db, crypto: FieldCrypto, giftId: string): Promise<{ ok: boolean; error?: string }> {
  const g = (
    await db.query(
      `SELECT g.*, b.name, b.display_name, b.contact_phone FROM gift_certificates g JOIN businesses b ON b.id = g.business_id WHERE g.id = $1`,
      [giftId],
    )
  ).rows[0];
  if (!g || g.voided_at) return { ok: false, error: "This certificate is void." };
  if (!g.recipient_email_enc) return { ok: false, error: "There is no email address for the recipient." };
  const settings = await mailSettings(db, crypto, g.business_id);
  if (!settings) return { ok: false, error: "Set up email under More, Email and reminders first." };
  const log = (
    await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, gift_id, status, attempts) VALUES ($1,'gift',$2,'sending',1) RETURNING id", [g.business_id, g.id])
  ).rows[0]!.id;
  const msg = giftEmail({
    business: g.display_name || g.name,
    phone: g.contact_phone,
    recipient: crypto.decrypt(g.recipient_name_enc),
    from: crypto.decrypt(g.from_name_enc),
    message: g.message_enc ? crypto.decrypt(g.message_enc) : "",
    cents: g.initial_cents,
    code: crypto.decrypt(g.code_enc),
    design: g.design,
  });
  try {
    await sendMail(settings, crypto.decrypt(g.recipient_email_enc), msg.subject, msg.text, msg.html);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    await db.query("UPDATE gift_certificates SET delivered_at = now() WHERE id = $1", [g.id]);
    return { ok: true };
  } catch (err) {
    const error = redactPhi(String((err as Error).message ?? err)).text.slice(0, 200);
    await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = $1", [log, error]);
    return { ok: false, error };
  }
}

/** Sends certificates whose chosen delivery time has come (each is tried at most 3 times). */
export async function sendDueGifts(db: Db, crypto: FieldCrypto, now = Date.now()): Promise<{ sent: number; failed: number }> {
  const due = (
    await db.query<{ id: string }>(
      `SELECT g.id FROM gift_certificates g
        WHERE g.deliver_method = 'email' AND g.delivered_at IS NULL AND g.voided_at IS NULL AND g.deliver_at <= $1
          AND (SELECT COUNT(*) FROM email_log l WHERE l.gift_id = g.id AND l.status = 'failed') < 3`,
      [new Date(now).toISOString()],
    )
  ).rows;
  let sent = 0;
  let failed = 0;
  for (const g of due) {
    const r = await sendGiftEmail(db, crypto, g.id);
    if (r.ok) sent++;
    else failed++;
  }
  return { sent, failed };
}
