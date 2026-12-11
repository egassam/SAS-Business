import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  DOOR_RADIUS_METERS,
  can,
  doorHoursProblem,
  doorOpenAt,
  formatMinute,
  mayEnter,
  nearDoor,
  utcToZoned,
  weekdayOfDate,
  type DoorHours,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { KisiError, type KisiApi } from "../kisi.js";
import { ACCOUNT_COLS, catchUp, statusOf, type AccountRow, type PlanRow } from "./memberships.js";

interface DoorRow {
  timezone: string;
  kisi_api_key_enc: string | null;
  kisi_lock_id: string | null;
  kisi_lock_name: string | null;
  door_lat: number | null;
  door_lng: number | null;
  door_radius_m: number;
  door_hours: DoorHours;
  door_members_on: boolean;
  member_grace_days: number;
}

const dayHours = z.object({ open: z.number().int().min(0).max(1440), close: z.number().int().min(0).max(1440) }).nullable();

/**
 * Opening the door from a phone through the business's Kisi account (owner, 2026-12-11).
 * Members in good standing open it from their own page, within the owner's door hours,
 * and only near the gym (the phone's location is checked, never kept or sent to Kisi).
 * Staff can open it from the check-in screen for someone checked in today.
 */
export function doorCore(db: Db, crypto: FieldCrypto, kisi: KisiApi) {
  async function row(businessId: string): Promise<DoorRow> {
    return (
      await db.query<DoorRow>(
        `SELECT timezone, kisi_api_key_enc, kisi_lock_id, kisi_lock_name, door_lat, door_lng, door_radius_m, door_hours, door_members_on, member_grace_days
           FROM businesses WHERE id = $1`,
        [businessId],
      )
    ).rows[0]!;
  }
  /** What is still needed before the door can be opened from the app. */
  const needs = (r: DoorRow) => [
    ...(r.kisi_api_key_enc ? [] : ["Connect your Kisi account (enter the API key)."]),
    ...(r.kisi_lock_id ? [] : ["Choose which door to open."]),
    ...(r.door_lat !== null && r.door_lng !== null ? [] : ["Set where the door is (use your phone's location while you're at the door)."]),
  ];
  /** Staff can open it once Kisi and the door are set; members also need the door's place and it switched on. */
  const staffReady = (r: DoorRow) => !!(r.kisi_api_key_enc && r.kisi_lock_id);
  const membersReady = (r: DoorRow) => staffReady(r) && r.door_lat !== null && r.door_lng !== null && r.door_members_on;

  /** "Today the door is open 5:00 AM to 11:00 PM." or similar. */
  function hoursToday(hours: DoorHours, date: string): string {
    if (hours === null) return "The door can be opened any time.";
    const d = hours[weekdayOfDate(date)];
    if (!d) return "The door is closed today.";
    if (d.open === 0 && d.close === 1440) return "The door can be opened any time today.";
    return `Today the door can be opened from ${formatMinute(d.open)} to ${d.close === 1440 ? "midnight" : formatMinute(d.close)}.`;
  }

  /** Opens the lock and keeps a record (ids only). */
  async function unlock(businessId: string, r: DoorRow, who: { how: "member" | "staff" | "test"; accountId?: string | null; memberId?: string | null; userId?: string | null }) {
    let outcome: "opened" | "failed" = "opened";
    try {
      await kisi.unlock(crypto.decrypt(r.kisi_api_key_enc!), r.kisi_lock_id!);
    } catch (err) {
      outcome = "failed";
      await db.query("INSERT INTO door_opens (business_id, account_id, member_id, user_id, how, outcome) VALUES ($1,$2,$3,$4,$5,'failed')", [
        businessId, who.accountId ?? null, who.memberId ?? null, who.userId ?? null, who.how,
      ]);
      if (err instanceof KisiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
        throw new HttpError(502, "door_failed", who.how === "member" ? "The door didn't open. Ask the front desk to let you in." : err.message);
      }
      throw new HttpError(502, "door_failed", who.how === "member" ? "The door didn't open. Try again in a moment, or ask the front desk." : "The door didn't open: Kisi didn't answer. Try again in a moment.");
    }
    await db.query("INSERT INTO door_opens (business_id, account_id, member_id, user_id, how, outcome) VALUES ($1,$2,$3,$4,$5,$6)", [
      businessId, who.accountId ?? null, who.memberId ?? null, who.userId ?? null, who.how, outcome,
    ]);
  }

  /**
   * A member opening the door from their own page. Checks, in order: the door is set up for
   * members, the person is on this membership, the membership lets them in, the door hours,
   * the phone is near the door, and visits left this month. Then opens it and counts today's
   * check-in (once a day).
   */
  async function memberOpen(a: AccountRow & { business_id: string }, memberId: string, phone: { lat: number; lng: number; accuracyMeters: number }, ip: string) {
    const businessId = a.business_id;
    const r = await row(businessId);
    if (!membersReady(r)) throw new HttpError(409, "door_off", "Opening the door from your phone isn't available here.");
    const person = (await db.query<{ id: string; client_id: string }>("SELECT id, client_id FROM membership_members WHERE id = $1 AND account_id = $2 AND removed_at IS NULL", [memberId, a.id])).rows[0];
    if (!person) throw new HttpError(404, "not_found", "Choose who is coming in.");
    const now = utcToZoned(Date.now(), r.timezone);
    await catchUp(db, businessId, now.date, a.id);
    const fresh = (await db.query<AccountRow>(`SELECT ${ACCOUNT_COLS} FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id WHERE a.id = $1`, [a.id])).rows[0]!;
    const status = await statusOf(db, fresh, now.date, r.member_grace_days);
    const refuse = async (code: string, message: string) => {
      await recordAudit(db, { action: "membership.door_open", outcome: "denied", actorUserId: null, businessId, resourceType: "membership", resourceId: a.id, ip, metadata: { memberId, reason: code } });
      throw new HttpError(403, code, message);
    };
    if (!mayEnter(status)) {
      await refuse(
        "not_allowed",
        status === "frozen"
          ? "Your membership is frozen, so the door won't open."
          : status === "ended"
            ? "Your membership has ended, so the door won't open."
            : status === "not_started"
              ? "Your membership hasn't started yet."
              : "A payment is late, so the door won't open. Update your card on this page, or see the front desk.",
      );
    }
    if (!doorOpenAt(r.door_hours, now.date, now.minute)) await refuse("door_closed", `The door is closed right now. ${hoursToday(r.door_hours, now.date)}`);
    if (!nearDoor({ lat: r.door_lat!, lng: r.door_lng!, radiusMeters: r.door_radius_m }, phone)) {
      await refuse("too_far", "You need to be at the door to open it. Try again when you're there.");
    }
    const plan = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1", [fresh.plan_id])).rows[0]!;
    const inToday = (await db.query("SELECT 1 FROM membership_checkins WHERE member_id = $1 AND visit_date = $2", [person.id, now.date])).rowCount! > 0;
    if (!inToday && plan.access === "visits") {
      const used = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1 AND to_char(visit_date, 'YYYY-MM') = $2", [person.id, now.date.slice(0, 7)])).rows[0]!.n;
      if (used >= plan.visits_per_month!) await refuse("no_visits_left", `All ${plan.visits_per_month} visits this month are used. See the front desk.`);
    }
    await unlock(businessId, r, { how: "member", accountId: a.id, memberId: person.id });
    if (!inToday) {
      await db.query("INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date, overridden, created_by) VALUES ($1,$2,$3,$4,$5,false,NULL)", [
        businessId, a.id, person.id, person.client_id, now.date,
      ]);
    }
    await recordAudit(db, { action: "membership.door_open", outcome: "success", actorUserId: null, businessId, resourceType: "membership", resourceId: a.id, ip, metadata: { memberId: person.id, checkedIn: !inToday } });
    return { ok: true, checkedIn: !inToday };
  }

  /** For the member's page: whether to show the button, and today's hours. */
  async function memberDoor(businessId: string, today: string) {
    const r = await row(businessId);
    return membersReady(r) ? { hoursToday: hoursToday(r.door_hours, today) } : null;
  }

  return { row, needs, staffReady, membersReady, hoursToday, unlock, memberOpen, memberDoor };
}

export async function registerDoor(app: FastifyInstance, { db, crypto, kisi }: { db: Db; crypto: FieldCrypto; kisi: KisiApi }): Promise<void> {
  const door = doorCore(db, crypto, kisi);
  const member = async (req: FastifyRequest, businessId: string, need: "sell" | "manage") => {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, need === "manage" ? "business:manage" : "sales:write")) throw new HttpError(403, "forbidden");
    return m;
  };

  async function settingsView(businessId: string) {
    const r = await door.row(businessId);
    return {
      connected: !!r.kisi_api_key_enc,
      lockId: r.kisi_lock_id,
      lockName: r.kisi_lock_name,
      lat: r.door_lat,
      lng: r.door_lng,
      radiusMeters: r.door_radius_m,
      hours: r.door_hours,
      membersOn: r.door_members_on,
      needs: door.needs(r),
      staffReady: door.staffReady(r),
    };
  }

  app.get<{ Params: { id: string } }>("/api/businesses/:id/door-settings", async (req) => {
    const m = await member(req, req.params.id, "manage");
    return settingsView(m.businessId);
  });

  /** Connects the business's Kisi account: the key is checked by listing its doors, then kept encrypted. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/door-settings/kisi", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const { apiKey } = z.object({ apiKey: z.string().trim().min(10, "Paste the whole API key from Kisi.").max(200) }).parse(req.body);
    let locks;
    try {
      locks = await kisi.locks(apiKey);
    } catch (err) {
      throw new HttpError(400, "kisi_refused", err instanceof KisiError ? err.message : "Kisi didn't answer. Try again in a moment.");
    }
    const only = locks.length === 1 ? locks[0]! : null;
    await db.query("UPDATE businesses SET kisi_api_key_enc = $2, kisi_lock_id = $3, kisi_lock_name = $4 WHERE id = $1", [m.businessId, crypto.encrypt(apiKey), only?.id ?? null, only?.name ?? null]);
    await recordAudit(db, { action: "door.connect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { doors: locks.length } });
    return { ...(await settingsView(m.businessId)), locks };
  });

  app.delete<{ Params: { id: string } }>("/api/businesses/:id/door-settings/kisi", async (req) => {
    const m = await member(req, req.params.id, "manage");
    await db.query("UPDATE businesses SET kisi_api_key_enc = NULL, kisi_lock_id = NULL, kisi_lock_name = NULL, door_members_on = false WHERE id = $1", [m.businessId]);
    await recordAudit(db, { action: "door.disconnect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return settingsView(m.businessId);
  });

  /** The doors the connected Kisi account can open. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/door-settings/locks", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const r = await door.row(m.businessId);
    if (!r.kisi_api_key_enc) throw new HttpError(409, "kisi_not_connected", "Connect your Kisi account first.");
    try {
      return { locks: await kisi.locks(crypto.decrypt(r.kisi_api_key_enc)) };
    } catch (err) {
      throw new HttpError(502, "kisi_refused", err instanceof KisiError ? err.message : "Kisi didn't answer. Try again in a moment.");
    }
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/door-settings", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = z
      .object({
        lockId: z.string().regex(/^[0-9A-Za-z_-]{1,40}$/).nullable(),
        lockName: z.string().trim().max(120).nullable(),
        lat: z.number().min(-90).max(90).nullable(),
        lng: z.number().min(-180).max(180).nullable(),
        radiusMeters: z.number().int().min(15, "Allow at least 15 meters (about 50 feet).").max(300, "Keep it within 300 meters (about 1,000 feet).").default(DOOR_RADIUS_METERS),
        hours: z.array(dayHours).length(7).nullable(),
        membersOn: z.boolean(),
      })
      .parse(req.body);
    const problem = doorHoursProblem(b.hours);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if ((b.lat === null) !== (b.lng === null)) throw new HttpError(400, "invalid_input", "Set the door's place again.");
    const r = await door.row(m.businessId);
    if (b.membersOn && (!r.kisi_api_key_enc || !b.lockId || b.lat === null)) {
      throw new HttpError(400, "invalid_input", "Connect Kisi, choose the door and set where it is before members can open it.");
    }
    await db.query(
      "UPDATE businesses SET kisi_lock_id = $2, kisi_lock_name = $3, door_lat = $4, door_lng = $5, door_radius_m = $6, door_hours = $7, door_members_on = $8 WHERE id = $1",
      [m.businessId, b.lockId, b.lockName, b.lat, b.lng, b.radiusMeters, b.hours === null ? null : JSON.stringify(b.hours), b.membersOn],
    );
    await recordAudit(db, { action: "door.settings", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { membersOn: b.membersOn, allDay: b.hours === null } });
    return settingsView(m.businessId);
  });

  /** The owner tries the door (it really opens). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/door/test", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const r = await door.row(m.businessId);
    if (!door.staffReady(r)) throw new HttpError(409, "door_not_ready", door.needs(r)[0] ?? "Set up the door first.");
    await door.unlock(m.businessId, r, { how: "test", userId: m.userId });
    await recordAudit(db, { action: "door.test", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { ok: true };
  });

  /** Staff open the door for a member checked in today (from the check-in screen). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/door/open", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const { memberId } = z.object({ memberId: z.uuid() }).parse(req.body);
    const r = await door.row(m.businessId);
    if (!door.staffReady(r)) throw new HttpError(409, "door_not_ready", "The door isn't set up yet. The owner sets it up under Memberships, Settings.");
    const today = utcToZoned(Date.now(), r.timezone).date;
    const k = (await db.query<{ account_id: string }>("SELECT account_id FROM membership_checkins WHERE business_id = $1 AND member_id = $2 AND visit_date = $3 LIMIT 1", [m.businessId, memberId, today])).rows[0];
    if (!k) throw new HttpError(409, "not_checked_in", "Check the member in first, then open the door.");
    await door.unlock(m.businessId, r, { how: "staff", accountId: k.account_id, memberId, userId: m.userId });
    await recordAudit(db, { action: "membership.door_open", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: k.account_id, ip: req.ip, metadata: { memberId, by: "staff" } });
    return { ok: true };
  });

  /** Whether the check-in screen shows "Open the door". */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/door/status", async (req) => {
    const m = await member(req, req.params.id, "sell");
    return { ready: door.staffReady(await door.row(m.businessId)) };
  });
}
