import type { Db } from "./db.js";
import { publicBase } from "./intake-links.js";

/**
 * The address of the business's client portal for emails (owner, 2026-12-13: in confirmations,
 * reminders, invoice emails and receipts/thank-you emails), or null when the portal is off or
 * in testing (only invited clients),
 * the business is closed, or there is no address clients can open. The address names the
 * business only (its booking page name), never the client.
 */
export async function portalUrl(db: Pick<Db, "query">, businessId: string, publicUrl?: string): Promise<string | null> {
  return portalAddress(db, businessId, publicUrl, false);
}

/**
 * The portal's address for an invitation (owner, 2026-12-14): also while the portal is in
 * testing, when only invited clients can sign in and other emails leave the link out.
 */
export async function portalInviteUrl(db: Pick<Db, "query">, businessId: string, publicUrl?: string): Promise<string | null> {
  return portalAddress(db, businessId, publicUrl, true);
}

async function portalAddress(db: Pick<Db, "query">, businessId: string, publicUrl: string | undefined, testingToo: boolean): Promise<string | null> {
  const b = (
    await db.query<{ portal_enabled: boolean; portal_testing: boolean; booking_slug: string | null; closed_at: string | null }>(
      "SELECT portal_enabled, portal_testing, booking_slug, closed_at FROM businesses WHERE id = $1",
      [businessId],
    )
  ).rows[0];
  if (!b?.portal_enabled || !b.booking_slug || b.closed_at) return null;
  if (b.portal_testing && !testingToo) return null;
  const base = await publicBase(db, businessId, publicUrl);
  return base ? `${base}/portal/${b.booking_slug}` : null;
}

/** The portal line for a plain-text email. */
export const portalText = (url: string) => `See your appointments, receipts and anything owed in your client portal:\n${url}`;
/** The portal line for an HTML email. */
export const portalHtml = (url: string, esc: (s: string) => string) =>
  `<p>See your appointments, receipts and anything owed in your client portal: <a href="${esc(url)}">Open my client portal</a></p>`;
