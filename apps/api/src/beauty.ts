import type { PoolClient } from "pg";
import { looksLikeBeauty, looksLikePatchTest, type BeautyIntake, type PatchTest } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { guessLessonServices } from "./lessons.js";

/** Lash, brow, waxing and tanning (owner, 2026-12-24): which services ask for the beauty form, and patch tests. */
type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

export const beautyOn = async (db: Pick<Db, "query">, businessId: string): Promise<boolean> =>
  !!(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND NOT 'beauty' = ANY(menu_off)", [businessId])).rowCount;

/** SQL: the service `s` asks for the beauty form, and the business uses that part. */
export const isBeautySql = (s: string): string => `(COALESCE(${s}.beauty, false) AND EXISTS (SELECT 1 FROM businesses bb WHERE bb.id = ${s}.business_id AND NOT 'beauty' = ANY(bb.menu_off)))`;

/** Marks services that are most likely lash, brow, waxing or tanning, where the part is on: the ones just added, or all when it's turned on. */
export async function guessBeautyServices(q: Pick<PoolClient, "query">, businessId: string, ids: string[] | null): Promise<void> {
  const rows = (await q.query<{ id: string; name: string; specialty: string | null }>("SELECT id, name, specialty FROM services WHERE business_id = $1 AND NOT beauty AND NOT lesson AND NOT training AND ($2::uuid[] IS NULL OR id = ANY($2)) AND EXISTS (SELECT 1 FROM businesses b WHERE b.id = $1 AND NOT 'beauty' = ANY(b.menu_off))", [businessId, ids])).rows;
  for (const r of rows) if (looksLikeBeauty(r.name, r.specialty)) await q.query("UPDATE services SET beauty = true, patch_test = $2 WHERE id = $1", [r.id, looksLikePatchTest(r.name)]);
}

/** New services are marked as lessons or beauty by their name and who does them, where those parts are on. */
export async function guessServices(q: Pick<PoolClient, "query">, businessId: string, ids: string[] | null): Promise<void> {
  await guessLessonServices(q, businessId, ids);
  await guessBeautyServices(q, businessId, ids);
}

export const patchTestOf = (crypto: FieldCrypto, enc: string | null | undefined): PatchTest | null => (enc ? (JSON.parse(crypto.decrypt(enc)) as PatchTest) : null);

/** The newer of the one on record and the one on a form the client just signed. */
export async function patchTestFromForm(q: Q, crypto: FieldCrypto, clientId: string, f: BeautyIntake): Promise<boolean> {
  if (!f.patchTest || !f.patchTestDate) return false;
  const have = patchTestOf(crypto, (await q.query("SELECT patch_test_enc FROM clients WHERE id = $1 FOR UPDATE", [clientId])).rows[0]?.patch_test_enc as string | null);
  // On the same day, a reaction is never lost.
  if (have && (have.date > f.patchTestDate || (have.date === f.patchTestDate && (have.reacted || !f.patchTestReacted)))) return false;
  const test: PatchTest = { date: f.patchTestDate, reacted: f.patchTestReacted === true, from: "form" };
  await q.query("UPDATE clients SET patch_test_enc = $2 WHERE id = $1", [clientId, crypto.encrypt(JSON.stringify(test))]);
  return true;
}
