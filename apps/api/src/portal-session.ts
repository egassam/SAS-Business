import type { FastifyRequest } from "fastify";
import { recordAudit } from "./audit.js";
import { HttpError } from "./auth.js";
import { randomToken, sha256, type FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { PORTAL_COOKIE, VIEW_CLIENT_SQL } from "./practice-view.js";

/**
 * Who is signed in to a business's client portal: used by the portal itself, and by online booking and the waitlist,
 * where a signed-in client books on their own record (owner, 2026-12-23).
 */
export const IDLE_MINUTES = 30;

export interface PortalBusiness {
  id: string;
  name: string;
  timezone: string;
  contact_phone: string | null;
  phone_contact: string;
  booking_enabled: boolean;
  booking_slug: string;
  brand_color: string | null;
  logo_mime: string | null;
  logo_version: number;
  /** Testing (owner, 2026-12-14): only invited clients can sign in. */
  portal_testing: boolean;
  classes_online: boolean;
  /** Memberships are sold on the Join page. */
  join_online: boolean;
  gifts_online: boolean;
}

export interface PortalClient {
  id: string;
  name: string;
  phone: string;
  email: string;
  emailReminders: boolean;
  marketingEmails: boolean;
  /** Their parent's record, for a student whose parent is the contact. */
  parentId?: string | null;
}

/** Keys to the membership page opened from the portal start like this; the ones in emails and QR codes don't. */
const MEMBER_KEY = "portal-";

export function portalSessions({ db, crypto }: { db: Db; crypto: FieldCrypto }) {
  const emailHash = (businessId: string, email: string) => crypto.lookup(`portal-email:${businessId}:${email.trim().toLowerCase()}`);

  async function business(slug: string): Promise<PortalBusiness> {
    const b = (
      await db.query(
        `SELECT id, COALESCE(display_name, name) AS name, timezone, contact_phone, phone_contact, booking_enabled, booking_slug, brand_color, logo_mime, logo_version, portal_testing, classes_online,
                (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AND EXISTS (SELECT 1 FROM membership_plans mp WHERE mp.business_id = businesses.id AND mp.active AND mp.online)) AS join_online,
                (online_gifts_enabled AND stripe_secret_enc IS NOT NULL) AS gifts_online
           FROM businesses WHERE booking_slug = $1 AND portal_enabled AND closed_at IS NULL`,
        [slug.toLowerCase()],
      )
    ).rows[0];
    if (!b) throw new HttpError(404, "not_found", "This client portal isn't available. Check the address with the business.");
    return b;
  }

  /** The business's clients whose email matches (decrypted here: emails are stored encrypted). */
  async function clientsFor(businessId: string, hash: string): Promise<PortalClient[]> {
    const rows = (
      await db.query(
        "SELECT id, name_enc, phone_enc, email_enc, email_reminders, marketing_emails, parent_id FROM clients WHERE business_id = $1 AND email_enc IS NOT NULL AND archived_at IS NULL ORDER BY parent_id IS NOT NULL, created_at",
        [businessId],
      )
    ).rows;
    const out: PortalClient[] = [];
    for (const r of rows) {
      const email = crypto.decrypt(r.email_enc);
      if (emailHash(businessId, email) !== hash) continue;
      out.push({ id: r.id, name: crypto.decrypt(r.name_enc), phone: r.phone_enc ? crypto.decrypt(r.phone_enc) : "", email, emailReminders: r.email_reminders, marketingEmails: r.marketing_emails, parentId: r.parent_id });
    }
    return out;
  }

  /**
   * The clients a code or session at this email may see. While the portal is in testing, only
   * an email that was sent an invitation (to any of its clients, as a family shares one) gets in;
   * everyone else is answered as if the email weren't on file.
   */
  async function signInClients(b: PortalBusiness, hash: string): Promise<PortalClient[]> {
    const found = await clientsFor(b.id, hash);
    if (!b.portal_testing || !found.length) return found;
    const invited = await db.query("SELECT 1 FROM portal_invites WHERE business_id = $1 AND client_id = ANY($2) AND status = 'sent' LIMIT 1", [b.id, found.map((c) => c.id)]);
    return invited.rowCount ? found : [];
  }

  /** "View as client" in the practice business: that one client, with or without an email. */
  async function viewedClient(businessId: string, clientId: string): Promise<PortalClient[]> {
    const rows = (await db.query(`SELECT c.id, c.name_enc, c.phone_enc, c.email_enc, c.email_reminders, c.marketing_emails FROM clients c WHERE ${VIEW_CLIENT_SQL}`, [clientId, businessId])).rows;
    return rows.map((r) => ({ id: r.id, name: crypto.decrypt(r.name_enc), phone: r.phone_enc ? crypto.decrypt(r.phone_enc) : "", email: r.email_enc ? crypto.decrypt(r.email_enc) : "", emailReminders: r.email_reminders, marketingEmails: r.marketing_emails }));
  }

  /** The signed-in client's session for this business, or a 401. Keeps it alive while in use. */
  async function session(req: FastifyRequest, b: PortalBusiness): Promise<{ id: string; clients: PortalClient[]; /** "View as client" in the practice business. */ viewing: boolean }> {
    const token = req.cookies[PORTAL_COOKIE];
    const signedOut = new HttpError(401, "portal_signed_out", "Please sign in again.");
    if (!token) throw signedOut;
    const s = (
      await db.query<{ id: string; email_hash: string; view_client_id: string | null }>(
        `UPDATE portal_sessions SET last_seen_at = now()
          WHERE token_hash = $1 AND business_id = $2 AND expires_at > now() AND last_seen_at > now() - $3 * interval '1 minute'
          RETURNING id, email_hash, view_client_id`,
        [sha256(token), b.id, IDLE_MINUTES],
      )
    ).rows[0];
    if (!s) throw signedOut;
    const clients = s.view_client_id ? await viewedClient(b.id, s.view_client_id) : await signInClients(b, s.email_hash);
    // The business removed or changed the email: the session ends.
    if (!clients.length) {
      await db.query("DELETE FROM portal_sessions WHERE id = $1", [s.id]);
      throw signedOut;
    }
    return { id: s.id, clients, viewing: !!s.view_client_id };
  }

  /** A key to the membership page (`/member#<key>`) that works only as long as this portal session. */
  async function memberKey(sessionId: string, accountId: string): Promise<string> {
    const key = `${MEMBER_KEY}${randomToken(32)}`;
    await db.query("INSERT INTO member_portal_links (portal_session_id, account_id, token_hash) VALUES ($1,$2,$3)", [sessionId, accountId, sha256(key)]);
    return key;
  }

  /**
   * The membership a portal key opens, or null when the key isn't from the portal. Using the page keeps the portal signed in.
   * Refused once the portal session ended, or the person who pays is no longer one of its clients.
   */
  async function memberKeyAccount(key: string): Promise<{ accountId: string; slug: string } | null> {
    if (!key.startsWith(MEMBER_KEY)) return null;
    const signedOut = new HttpError(401, "portal_signed_out", "You were signed out of the client portal. Sign in there again to open your membership.");
    const r = (
      await db.query<{ account_id: string; payer_id: string; slug: string; email_hash: string; view_client_id: string | null }>(
        `UPDATE portal_sessions s SET last_seen_at = now() FROM member_portal_links l, member_accounts a, businesses b
          WHERE l.token_hash = $1 AND s.id = l.portal_session_id AND a.id = l.account_id AND b.id = s.business_id AND a.business_id = b.id AND b.portal_enabled AND b.closed_at IS NULL
            AND s.expires_at > now() AND s.last_seen_at > now() - $2 * interval '1 minute'
          RETURNING a.id AS account_id, a.client_id AS payer_id, b.booking_slug AS slug, s.email_hash, s.view_client_id`,
        [sha256(key), IDLE_MINUTES],
      )
    ).rows[0];
    if (!r) throw signedOut;
    const b = await business(r.slug);
    const clients = r.view_client_id ? await viewedClient(b.id, r.view_client_id) : await signInClients(b, r.email_hash);
    if (!clients.some((c) => c.id === r.payer_id)) throw signedOut;
    return { accountId: r.account_id, slug: r.slug };
  }

  /**
   * The signed-in client a booking or waitlist request is for (the family member they picked), or a 401.
   * Only ever one of the session's own clients, in this business.
   */
  async function bookingClient(req: FastifyRequest, slug: string, businessId: string, clientId: string): Promise<PortalClient> {
    const b = await business(slug);
    if (b.id !== businessId) throw new HttpError(404, "not_found");
    const c = (await session(req, b)).clients.find((x) => x.id === clientId);
    if (!c) throw new HttpError(404, "not_found", "Choose who the appointment is for.");
    return c;
  }

  /** The new phone number goes on their record. Agreeing to texts was for the old number, so that ends. */
  async function savePhone(businessId: string, c: PortalClient, phone: string, ip: string): Promise<void> {
    if (sameDigits(phone, c.phone)) return;
    await db.query("UPDATE clients SET phone_enc = $3, text_ok = false WHERE id = $2 AND business_id = $1", [businessId, c.id, crypto.encrypt(phone)]);
    await recordAudit(db, { action: "portal.contact_update", outcome: "success", businessId, resourceType: "client", resourceId: c.id, ip, metadata: { source: "booking" } });
  }

  /** The client said yes to this provider seeing their record: kept like any other sharing choice, and can be ended the same way. */
  async function shareWithProvider(businessId: string, clientId: string, userId: string, ip: string): Promise<void> {
    await db.query(
      `INSERT INTO client_access (client_id, user_id, business_id, kind, source, granted_by) VALUES ($1,$2,$3,'shared','booking',NULL)
       ON CONFLICT (client_id, user_id) DO UPDATE SET revoked_at = NULL, revoked_by = NULL`,
      [clientId, userId, businessId],
    );
    await recordAudit(db, { action: "client.sharing_update", outcome: "success", actorUserId: null, businessId, resourceType: "client", resourceId: clientId, ip, metadata: { providerId: userId, clientAgreed: true, source: "booking" } });
  }

  return { emailHash, business, clientsFor, signInClients, session, memberKey, memberKeyAccount, bookingClient, savePhone, shareWithProvider };
}

export type PortalSessions = ReturnType<typeof portalSessions>;

const digits = (v: string) => v.replace(/\D/g, "").slice(-10);
export const sameDigits = (a: string, b: string) => digits(a) === digits(b);
export const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
