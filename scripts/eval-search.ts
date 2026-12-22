// Scores a search parser on a labeled set of plain-English queries.
// Usage: npm run eval -- [dev|test|hard]
import { readFileSync } from "node:fs";
import { parseWithRules } from "../src/search/rules.js";
import type { JobFilter } from "../src/search/vocab.js";

const FIELDS = ["titleContains", "location", "remote", "minSalary", "skill"] as const;
const split = process.argv.find((a) => ["dev", "test", "hard"].includes(a)) ?? "test";
const cases = JSON.parse(readFileSync(new URL(`../eval/${split}.json`, import.meta.url), "utf8")) as {
  query: string;
  expected: JobFilter;
}[];

const parse = async (q: string): Promise<JobFilter> => parseWithRules(q);

let exact = 0;
let fieldsRight = 0;
const misses: string[] = [];
for (const c of cases) {
  const got = await parse(c.query);
  let allRight = true;
  for (const f of FIELDS) {
    const want = c.expected[f] ?? null;
    const have = got[f] ?? null;
    if (want === have) fieldsRight++;
    else {
      allRight = false;
      misses.push(`  "${c.query}": ${f} expected ${JSON.stringify(want)}, got ${JSON.stringify(have)}`);
    }
  }
  if (allRight) exact++;
}

console.log(`Parser: rules | split: ${split} | ${cases.length} queries`);
console.log(`Exact match (every field right): ${exact}/${cases.length} = ${((100 * exact) / cases.length).toFixed(1)}%`);
console.log(`Field accuracy: ${fieldsRight}/${cases.length * FIELDS.length} = ${((100 * fieldsRight) / (cases.length * FIELDS.length)).toFixed(1)}%`);
if (misses.length) console.log("Misses:\n" + misses.join("\n"));
