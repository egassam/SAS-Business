import { formatCents, giftHowTo, giftLook, readableTextOn } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailErrorText, mailSettings, sendClientMail } from "./email.js";
import { giftPdf, giftPdfName, type GiftCardData } from "./gift-pdf.js";

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Everything drawn on a certificate, from its row (decrypted here, only to draw or send it). */
export async function giftCardData(db: Db, crypto: FieldCrypto, g: Record<string, unknown>): Promise<GiftCardData> {
  const b = (
    await db.query<{ name: string; display_name: string | null; contact_phone: string | null; phone_contact: string; brand_color: string | null; logo: Buffer | null; logo_mime: string | null }>(
      "SELECT name, display_name, contact_phone, phone_contact, brand_color, logo, logo_mime FROM businesses WHERE id = $1",
      [g.business_id],
    )
  ).rows[0]!;
  const dec = (v: unknown) => (v ? crypto.decrypt(v as string) : "");
  return {
    business: b.display_name || b.name,
    phone: b.contact_phone,
    phoneVia: b.phone_contact,
    recipient: dec(g.recipient_name_enc),
    from: dec(g.from_name_enc),
    message: dec(g.message_enc),
    headline: dec(g.headline_enc),
    goodFor: dec(g.good_for_enc),
    cents: g.initial_cents as number,
    code: dec(g.code_enc),
    design: g.design as string,
    expiresOn: (g.expires_on as string | null) ?? null,
    brandColor: b.brand_color,
    logo: b.logo && b.logo_mime ? { bytes: b.logo, mime: b.logo_mime } : null,
  };
}

/** The certificate as an email, in its design's colors, with the printable PDF attached. */
export function giftEmail(g: Omit<GiftCardData, "logo" | "brandColor"> & { brandColor?: string | null }) {
  const look = giftLook(g.design, g.brandColor);
  const onBand = readableTextOn(look.background);
  const amount = formatCents(g.cents);
  const subject = `${g.from} sent you a ${amount} gift certificate for ${g.business}`;
  const how = giftHowTo(g.phone, g.phoneVia, g.expiresOn);
  const text = [
    `Hi ${g.recipient},`,
    "",
    ...(g.headline ? [g.headline, ""] : []),
    `${g.from} sent you a gift certificate for ${amount} at ${g.business}.`,
    ...(g.goodFor ? [`Good for ${g.goodFor}.`] : []),
    ...(g.message ? ["", `"${g.message}"`] : []),
    "",
    `Your code: ${g.code}`,
    how,
    "",
    "Your gift certificate is attached as a PDF, to print or keep on your phone.",
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;max-width:32rem;margin:auto;background:${look.background};border-radius:16px;padding:20px 14px;text-align:center">
<p style="margin:0 0 12px;color:${onBand};font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:13px">${esc(g.business)}</p>
<div style="background:${look.panel};color:${look.ink};border-radius:12px;padding:22px">
${g.headline ? `<p style="margin:0;font-family:Georgia,serif;font-style:italic;font-weight:700;font-size:28px;color:${look.accent}">${esc(g.headline)}</p>` : ""}
<p style="margin:8px 0 0;color:${look.accent};font-weight:700;letter-spacing:.12em;text-transform:uppercase;font-size:12px">Gift certificate</p>
<p style="font-size:40px;font-weight:800;margin:4px 0;color:${look.accent}">${esc(amount)}</p>
${g.goodFor ? `<p style="margin:0 0 8px">Good for ${esc(g.goodFor)}</p>` : ""}
<p style="margin:8px 0">For <strong>${esc(g.recipient)}</strong> · From <strong>${esc(g.from)}</strong></p>
${g.message ? `<p style="font-family:Georgia,serif;font-style:italic">“${esc(g.message)}”</p>` : ""}
<p style="font-family:Menlo,Consolas,monospace;font-size:20px;letter-spacing:.08em;font-weight:700;background:#f3f4f6;color:#111827;padding:10px;border-radius:8px;margin:14px 0">${esc(g.code)}</p>
<p style="color:#4b5563;font-size:14px;margin:0">${esc(how)}</p>
</div>
<p style="margin:12px 0 0;color:${onBand};font-size:13px">Your gift certificate is attached as a PDF, to print or keep on your phone.</p></div>`;
  return { subject, text, html };
}

/**
 * Emails one certificate to its recipient. Returns false when it cannot be sent.
 * Only one send of a certificate runs at a time (`busy` when another is under way). With
 * `onlyIfNotDelivered` (the first delivery, not a re-send), a certificate already delivered is skipped.
 */
export async function sendGiftEmail(
  db: Db,
  crypto: FieldCrypto,
  giftId: string,
  opts: { onlyIfNotDelivered?: boolean } = {},
): Promise<{ ok: boolean; error?: string; busy?: boolean; skipped?: boolean }> {
  const first = (await db.query("SELECT * FROM gift_certificates WHERE id = $1", [giftId])).rows[0];
  if (!first || first.voided_at) return { ok: false, error: "This certificate is void." };
  if (!first.recipient_email_enc) return { ok: false, error: "There is no email address for the recipient." };
  const settings = await mailSettings(db, crypto, first.business_id);
  if (!settings) return { ok: false, error: "Set up email under More, Email and reminders first." };
  const claimed = await db.query<{ id: string }>(
    "INSERT INTO email_log (business_id, kind, gift_id, status, attempts) VALUES ($1,'gift',$2,'sending',1) ON CONFLICT (gift_id) WHERE kind = 'gift' AND status = 'sending' DO NOTHING RETURNING id",
    [first.business_id, first.id],
  );
  if (!claimed.rows[0]) return { ok: false, busy: true, error: "This certificate is being emailed right now." };
  const log = claimed.rows[0].id;
  // Read it again now that this send holds it: another send may have just finished.
  const g = (await db.query("SELECT * FROM gift_certificates WHERE id = $1", [giftId])).rows[0];
  if (opts.onlyIfNotDelivered && g.delivered_at) {
    await db.query("DELETE FROM email_log WHERE id = $1", [log]);
    return { ok: true, skipped: true };
  }
  const card = await giftCardData(db, crypto, g);
  const msg = giftEmail(card);
  try {
    const pdf = await giftPdf(card);
    await sendClientMail(settings, crypto.decrypt(g.recipient_email_enc), msg.subject, msg.text, msg.html, [{ filename: giftPdfName(card.code), content: pdf, contentType: "application/pdf" }]);
    // Delivered first, then the send is let go, so a waiting send sees it was delivered.
    await db.query("UPDATE gift_certificates SET delivered_at = now() WHERE id = $1", [g.id]);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    return { ok: true };
  } catch (err) {
    const error = mailErrorText(err).slice(0, 400);
    await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = $1", [log, error]);
    return { ok: false, error };
  }
}

/** Sends certificates whose chosen delivery time has come (each is tried at most 3 times). */
export async function sendDueGifts(db: Db, crypto: FieldCrypto, now = Date.now()): Promise<{ sent: number; failed: number }> {
  // A send still "sending" after 10 minutes was stopped (the server restarted): count it as failed.
  await db.query(
    "UPDATE email_log SET status = 'failed', error = 'Interrupted before it finished.' WHERE kind = 'gift' AND status = 'sending' AND created_at < now() - interval '10 minutes'",
  );
  const due = (
    await db.query<{ id: string }>(
      `SELECT g.id FROM gift_certificates g
        WHERE g.deliver_method = 'email' AND g.delivered_at IS NULL
          AND (SELECT closed_at FROM businesses b WHERE b.id = g.business_id) IS NULL AND g.voided_at IS NULL AND g.deliver_at <= $1
          AND (SELECT COUNT(*) FROM email_log l WHERE l.gift_id = g.id AND l.status = 'failed') < 3`,
      [new Date(now).toISOString()],
    )
  ).rows;
  let sent = 0;
  let failed = 0;
  for (const g of due) {
    const r = await sendGiftEmail(db, crypto, g.id, { onlyIfNotDelivered: true });
    if (r.busy || r.skipped) continue;
    if (r.ok) sent++;
    else failed++;
  }
  return { sent, failed };
}
