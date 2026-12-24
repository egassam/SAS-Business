import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { deleteFormVideos } from "./fitness-progress.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import { patchTestOf } from "../beauty.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

/**
 * Tables whose rows simply move to the kept client. Every table with a foreign key to clients is
 * either here or handled below; test/client-merge.test.ts checks that none is missed.
 */
export const MOVED_TABLES = [
  "appointments",
  "client_addresses",
  "estimates",
  "estimate_deposits",
  "sales",
  "later_charges",
  "soap_notes",
  "training_visits",
  "client_levels",
  "lesson_visits",
  "email_log",
  "text_log",
  "hand_texts",
  "client_packages",
  "class_packs",
  "online_gift_orders",
  "visit_outcomes",
  "intake_requests",
  "intake_forms",
  "client_credit_entries",
  "invoices",
  "emergency_access",
  "waitlist_entries",
  "member_accounts",
  "membership_members",
  "membership_checkins",
  "class_bookings",
  "portal_fee_payments",
  "sale_drafts",
  "portal_invites",
  "booking_deposits",
  "client_policies",
  "claims",
  "fitness_sets",
  "fitness_hurts",
  "fitness_plans",
  "fitness_goals",
  "fitness_measures",
  "fitness_photos",
  "fitness_form_checks",
  "fitness_notes",
] as const;

/** Practice "View as client" sessions (view_client_id): not records. They end when the duplicate is deleted (ON DELETE CASCADE). */
export const ENDED_TABLES = ["portal_sessions", "fitness_phones"];

/** Tables where the kept client may already have the same row (a unique key with client_id): the kept row wins. */
export const DEDUPED_TABLES: Record<string, string[]> = {
  client_access: ["user_id"],
  client_prices: ["item_kind", "item_id"],
  campaign_recipients: ["campaign_id"],
  auto_email_log: ["kind", "occasion"],
  client_rewards: ["kind", "occasion"],
  client_billing: ["business_id"],
  fitness_trainers: ["user_id"],
  fitness_people: ["business_id"],
  fitness_photo_viewers: ["user_id"],
  fitness_checkins: ["week"],
  fitness_notes_ok: ["business_id"],
};

/**
 * Merging two client records (owner, 2026-12-07: "a merge clients option"). Everything recorded for the
 * duplicate (visits, notes, forms, sales, invoices, packages, credit, prices, sharing) moves to the kept
 * client; contact details the kept client lacks are filled in from the duplicate; then the duplicate is
 * removed. One transaction: all of it happens or none of it.
 */
export async function registerClientMerge(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const ids = z.object({ duplicateId: z.uuid() });

  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/merge", async (req) => {
    // Owners and admins: it changes records across the business and can't be undone.
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const keepId = z.uuid().parse(req.params.clientId);
    const { duplicateId } = ids.parse(req.body);
    if (keepId === duplicateId) throw new HttpError(400, "invalid_input", "Choose a different client to merge.");
    await requireClient(db, m, keepId);
    await requireClient(db, m, duplicateId);

    const client = await db.connect();
    const moved: Record<string, number> = {};
    try {
      await client.query("BEGIN");
      const rows = (
        await client.query(
          "SELECT id, phone_enc, email_enc, birthday_enc, birth_date_enc, patch_test_enc, referred_by, parent_id, EXISTS (SELECT 1 FROM clients s WHERE s.parent_id = clients.id AND s.id <> ALL($2::uuid[])) AS students FROM clients WHERE business_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL FOR UPDATE",
          [m.businessId, [keepId, duplicateId]],
        )
      ).rows;
      const keep = rows.find((r) => r.id === keepId);
      const dup = rows.find((r) => r.id === duplicateId);
      if (!keep || !dup) throw new HttpError(404, "not_found");

      // Parents and students stay one level deep: a student can't take over a parent's students, or the other way round.
      const other = (v: string | null) => (v && v !== keepId && v !== duplicateId ? v : null);
      const parentId = other(keep.parent_id) ?? other(dup.parent_id);
      if (parentId && (keep.students || dup.students)) throw new HttpError(409, "conflict", "One of them has a parent and the other has students. Take the parent link off first, then merge.");

      // Only one open "opening balance" invoice per client is allowed.
      const openings = await client.query(
        "SELECT count(DISTINCT client_id)::int AS n FROM invoices WHERE client_id = ANY($1::uuid[]) AND opening AND state <> 'void'",
        [[keepId, duplicateId]],
      );
      if (openings.rows[0].n > 1) {
        throw new HttpError(409, "conflict", "Both clients have a starting balance invoice. Void one of them first, then merge.");
      }

      // Lets signed notes, intake forms and credit entries move to the kept client, and nothing else (migration 061).
      await client.query("SELECT set_config('sas.merging_client', $1, true)", [duplicateId]);
      // Both booked into the same class date: the kept client's booking stays, the duplicate's is cancelled.
      await client.query(
        `UPDATE class_bookings d SET status = 'cancelled', changed_at = now(), changed_by = $3
          WHERE d.client_id = $2 AND d.status IN ('paying','booked','waitlist','attended')
            AND EXISTS (SELECT 1 FROM class_bookings k WHERE k.client_id = $1 AND k.session_id = d.session_id AND k.status IN ('paying','booked','waitlist','attended'))`,
        [keepId, duplicateId, m.userId],
      );
      // One main job address: the kept client's, when it has one.
      await client.query("UPDATE client_addresses SET is_main = false WHERE client_id = $2 AND is_main AND EXISTS (SELECT 1 FROM client_addresses WHERE client_id = $1 AND is_main)", [keepId, duplicateId]);
      for (const table of MOVED_TABLES) {
        const r = await client.query(`UPDATE ${table} SET client_id = $1 WHERE client_id = $2`, [keepId, duplicateId]);
        if (r.rowCount) moved[table] = r.rowCount;
      }
      // Under 18 on either record: under 18, so no measurements or photos (owner, 2026-12-22).
      const minor = await client.query("UPDATE fitness_people SET minor = true, adult_at = NULL WHERE client_id = ANY($1::uuid[]) AND EXISTS (SELECT 1 FROM fitness_people WHERE client_id = ANY($1::uuid[]) AND minor)", [[keepId, duplicateId]]);
      if (minor.rowCount) {
        for (const table of ["fitness_measures", "fitness_photos"]) await client.query(`DELETE FROM ${table} WHERE client_id = $1`, [keepId]);
        await deleteFormVideos(client, keepId);
      }
      // Notes the client took back their OK for stay hidden: with such notes on either record, it's asked again.
      await client.query(
        "DELETE FROM fitness_notes_ok WHERE client_id = ANY($1::uuid[]) AND EXISTS (SELECT 1 FROM fitness_notes n WHERE n.client_id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM fitness_notes_ok o WHERE o.client_id = n.client_id))",
        [[keepId, duplicateId]],
      );
      // Who may see progress photos was chosen for each record's own photos: with two sets of photos in one, it's asked again.
      await client.query("DELETE FROM fitness_photo_viewers WHERE client_id = ANY($1::uuid[])", [[keepId, duplicateId]]);
      for (const [table, key] of Object.entries(DEDUPED_TABLES)) {
        const same = key.map((k) => `k.${k} IS NOT DISTINCT FROM d.${k}`).join(" AND ");
        const r = await client.query(
          `UPDATE ${table} d SET client_id = $1 WHERE d.client_id = $2 AND NOT EXISTS (SELECT 1 FROM ${table} k WHERE k.client_id = $1 AND ${same})`,
          [keepId, duplicateId],
        );
        if (r.rowCount) moved[table] = r.rowCount;
        await client.query(`DELETE FROM ${table} WHERE client_id = $1`, [duplicateId]); // the kept client already has these
      }
      // Referrals: people the duplicate referred now count for the kept client.
      await client.query("UPDATE clients SET referred_by = $1 WHERE referred_by = $2 AND id <> $1", [keepId, duplicateId]);
      await client.query("UPDATE clients SET referred_by = NULL WHERE id = $1 AND referred_by = $1", [keepId]);

      // The family: students of the duplicate are the kept client's now, and it takes the duplicate's parent if it has none.
      await client.query("UPDATE clients SET parent_id = NULL WHERE id = ANY($1::uuid[]) AND parent_id IS NOT NULL", [[keepId, duplicateId]]);
      await client.query("UPDATE clients SET parent_id = $1 WHERE parent_id = $2", [keepId, duplicateId]);

      // Contact details the kept client doesn't have yet. Its name, and its email choices, stay.
      await client.query(
        `UPDATE clients SET phone_enc = COALESCE(phone_enc, $2), email_enc = COALESCE(email_enc, $3), birthday_enc = COALESCE(birthday_enc, $4), birth_date_enc = COALESCE(birth_date_enc, $6),
           referred_by = COALESCE(referred_by, CASE WHEN $5::uuid = $1 THEN NULL ELSE $5::uuid END) WHERE id = $1`,
        [keepId, dup.phone_enc, dup.email_enc, dup.birthday_enc, dup.referred_by, dup.birth_date_enc],
      );
      // The newer patch test counts.
      const [mine, theirs] = [patchTestOf(crypto, keep.patch_test_enc), patchTestOf(crypto, dup.patch_test_enc)];
      if (theirs && (!mine || theirs.date > mine.date || (theirs.date === mine.date && theirs.reacted))) await client.query("UPDATE clients SET patch_test_enc = $2 WHERE id = $1", [keepId, dup.patch_test_enc]);
      if (parentId) await client.query("UPDATE clients SET parent_id = $2 WHERE id = $1", [keepId, parentId]);
      await client.query("SELECT set_config('sas.merging_client', '', true)");
      await client.query("DELETE FROM clients WHERE id = $1", [duplicateId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    // Ids and counts only: never names or contact details.
    await recordAudit(db, {
      action: "client.merge",
      outcome: "success",
      actorUserId: m.userId,
      businessId: m.businessId,
      resourceType: "client",
      resourceId: keepId,
      ip: req.ip,
      metadata: { mergedClientId: duplicateId, movedRecords: Object.values(moved).reduce((a, b) => a + b, 0) },
    });
    return { ok: true, moved };
  });
}
