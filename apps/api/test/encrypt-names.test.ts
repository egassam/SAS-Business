import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { encryptPlainNames, storedName } from "../src/encrypt-names.js";
import { setupApp } from "./helpers.js";

let db: Db;
let crypto: FieldCrypto;
const schema = `names_${Date.now()}`;

beforeAll(async () => {
  ({ db, crypto } = await setupApp());
  // Tables as they were before migration 080 ran its start step, in a schema of their own.
  await db.query(`CREATE SCHEMA ${schema}`);
  for (const t of ["sale_lines", "client_packages"]) {
    await db.query(`CREATE TABLE ${schema}.${t} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, name_enc text)`);
  }
  await db.query(`INSERT INTO ${schema}.sale_lines (name) VALUES ('Deep tissue 60 minutes'), ('Card fee')`);
  await db.query(`INSERT INTO ${schema}.client_packages (name) VALUES ('5 sessions, sciatica')`);
});
afterAll(async () => {
  await db.query(`DROP SCHEMA ${schema} CASCADE`);
});

/** The database as the app sees it, but in the test schema. */
const inSchema = {
  connect: async () => {
    const c = await db.connect();
    await c.query(`SET search_path TO ${schema}`);
    const release = c.release.bind(c);
    c.release = (err?: Error | boolean) => {
      void c.query("SET search_path TO DEFAULT").finally(() => release(err));
    };
    return c;
  },
} as unknown as Db;

describe("item and package names stored before encryption", () => {
  it("are encrypted at start, then the plain column is removed; running again does nothing", async () => {
    expect(await encryptPlainNames(inSchema, crypto)).toBe(3);
    const lines = (await db.query(`SELECT * FROM ${schema}.sale_lines ORDER BY name_enc`)).rows;
    expect(Object.keys(lines[0])).not.toContain("name");
    expect(lines.map((l) => storedName(crypto, l)).sort()).toEqual(["Card fee", "Deep tissue 60 minutes"]);
    expect(JSON.stringify(lines)).not.toContain("Deep tissue");
    const pkg = (await db.query(`SELECT * FROM ${schema}.client_packages`)).rows[0];
    expect(storedName(crypto, pkg)).toBe("5 sessions, sciatica");
    expect(await encryptPlainNames(inSchema, crypto)).toBe(0);
  });

  it("the app's own tables keep names encrypted only", async () => {
    for (const t of ["sale_lines", "client_packages"]) {
      const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1", [t])).rows.map((r) => r.column_name);
      expect(cols).toContain("name_enc");
      expect(cols).not.toContain("name");
    }
  });
});
