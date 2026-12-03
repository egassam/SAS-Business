/** Writes apps/site/public/app-latest.json from the tax tables in this version (run after adding or correcting a set). */
import { writeFileSync } from "node:fs";
import { appLatest } from "../src/payroll-tax-tables.ts";

writeFileSync(new URL("../../../apps/site/public/app-latest.json", import.meta.url), `${JSON.stringify(appLatest(), null, 2)}\n`);
console.log("apps/site/public/app-latest.json updated.");
