import pg from "pg";

/** Creates a fresh, empty test database for each run. Fake data only. */
export default async function setup() {
  const admin = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
  // TEST_DB_SUFFIX gives each part its own database when the suite runs in parts side by side (vitest --shard).
  const name = `sas_business_test${(process.env.TEST_DB_SUFFIX ?? "").replace(/\W/g, "")}`;
  const client = new pg.Client({ connectionString: admin });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${name}`);
  await client.end();
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
}
