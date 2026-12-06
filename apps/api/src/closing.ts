import { recordAudit } from "./audit.js";
import type { Db } from "./db.js";
import { exportPlan } from "./export.js";

/** How long a closed business waits before it is deleted (owner, 2026-12-06). */
export const CLOSED_DAYS = 30;

/**
 * Deletes a closed business for good, once its 30 days are up: every record in it,
 * including signed notes and forms. Kept: the activity log (ids only, 6 years), and the
 * team members' own accounts. One transaction per business, so it is all or nothing.
 */
export async function deleteBusiness(db: Db, businessId: string): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Lets the locked tables' triggers allow deleting this business's rows, in this transaction only.
    await client.query("SELECT set_config('sas.deleting_business', $1, true)", [businessId]);
    // Records that belong to the business through a parent (sale lines, addenda and so on) go first;
    // the rest go with the business (their foreign keys delete them with it).
    for (const plan of await exportPlan(client)) {
      if (plan.table === "businesses" || plan.where.startsWith("business_id")) continue;
      await client.query(`DELETE FROM "${plan.table}" WHERE ${plan.where}`, [businessId]);
    }
    await client.query("DELETE FROM businesses WHERE id = $1 AND closed_at IS NOT NULL", [businessId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await recordAudit(db, { action: "business.delete", outcome: "success", businessId, resourceType: "business", resourceId: businessId });
}

/** Deletes every closed business whose time is up. Returns how many were deleted. */
export async function deleteDueBusinesses(db: Db, log?: { error: (obj: object, msg: string) => void }): Promise<number> {
  const due = (await db.query<{ id: string }>("SELECT id FROM businesses WHERE delete_after <= now() ORDER BY delete_after LIMIT 20")).rows;
  let deleted = 0;
  for (const b of due) {
    try {
      await deleteBusiness(db, b.id);
      deleted += 1;
    } catch (err) {
      log?.error({ businessId: b.id, err: { name: (err as Error).name } }, "closed business could not be deleted");
    }
  }
  return deleted;
}
