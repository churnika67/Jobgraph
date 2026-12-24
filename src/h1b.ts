import { createReadStream, existsSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { DB } from "./db.js";
import { BOARDS } from "./ingest/sources.js";

/** Built by scripts/h1b/build.py from the Department of Labor's FY2026 LCA disclosure files. */
export const H1B_FILE = fileURLToPath(new URL("../data/h1b_fy2026.jsonl.gz", import.meta.url));
export const H1B_YEAR = 2026;
/** Filings in a job family at or above this count as "sponsors for this kind of role". */
export const SPONSOR_MIN = 5;

const SUFFIX = new Set(["INC", "LLC", "L L C", "CORP", "CORPORATION", "LTD", "LIMITED", "CO", "COMPANY", "LP", "LLP", "PBC", "PC", "PLLC", "INCORPORATED"]);

/** "Stripe, Inc." and "STRIPE, LLC" both become "STRIPE". Mirrors key() in scripts/h1b/build.py. */
export function h1bKey(name: string): string {
  const words = (name ?? "").toUpperCase().replace(/&AMP;/g, "&").replace(/[^A-Z0-9& ]+/g, " ").split(/\s+/).filter(Boolean);
  while (words.length && SUFFIX.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

type Row = { key: string; name: string; fy: number; filings: number; entry: number; titles: string[]; families: Record<string, unknown> };

/** Loads the employer file into h1b_employers when the table is empty or holds another year. Streams, so memory stays small. */
export async function loadH1b(db: DB, file = H1B_FILE, batch = 2000): Promise<number> {
  if (!existsSync(file)) return 0;
  const have = await db.get<{ n: number; fy: number | null }>("SELECT COUNT(*)::int AS n, MAX(fiscal_year) AS fy FROM h1b_employers");
  if (have && have.n > 0 && have.fy === H1B_YEAR) return 0;
  await db.run("DELETE FROM h1b_employers");
  let rows: Row[] = [];
  let total = 0;
  const flush = async () => {
    if (!rows.length) return;
    await db.run(
      `INSERT INTO h1b_employers (key, name, fiscal_year, filings, entry, titles, families)
       SELECT key, name, fy, filings, entry, titles, families
       FROM jsonb_to_recordset(?::jsonb) AS x(key text, name text, fy int, filings int, entry int, titles jsonb, families jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(rows)],
    );
    total += rows.length;
    rows = [];
  };
  const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    rows.push(JSON.parse(line));
    if (rows.length >= batch) await flush();
  }
  await flush();
  return total;
}

/** Points each company at its H-1B employer names: the board's aliases when it has them, else its normalized name. */
export async function linkCompanies(db: DB) {
  const boards = new Map(BOARDS.map((b) => [b.token, b.h1b ?? [h1bKey(b.name)]]));
  const rows = await db.all<{ id: number; name: string; slug: string; source: string }>(
    "SELECT id, name, slug, source FROM companies WHERE h1b_keys IS NULL OR source <> 'employer'");
  for (const r of rows) {
    const keys = (r.source !== "employer" && boards.get(r.slug)) || [h1bKey(r.name.replace(/\(demo\)/i, ""))];
    await db.run("UPDATE companies SET h1b_keys = ? WHERE id = ?", [keys, r.id]);
  }
}

export type Family = { category: string; filings: number; entryLevel: number; medianWage: number | null };
export type Sponsorship = { fiscalYear: number; filings: number; entryLevel: number; topTitles: string[]; employerNames: string[]; families: Family[] };

/** Sums one company's employer rows (a company can file under more than one legal name). */
export function mergeSponsorship(rows: { name: string; filings: number; entry: number; titles: string[]; families: Record<string, { n: number; entry: number; medianWage: number | null }> }[]): Sponsorship {
  const fam = new Map<string, Family & { weight: number }>();
  for (const r of rows) {
    for (const [category, f] of Object.entries(r.families)) {
      const cur = fam.get(category) ?? { category, filings: 0, entryLevel: 0, medianWage: null, weight: 0 };
      cur.filings += f.n;
      cur.entryLevel += f.entry;
      // Keep the median of the legal entity with the most filings in this family.
      if (f.n > cur.weight) { cur.medianWage = f.medianWage; cur.weight = f.n; }
      fam.set(category, cur);
    }
  }
  const sorted = [...rows].sort((a, b) => b.filings - a.filings);
  return {
    fiscalYear: H1B_YEAR,
    filings: rows.reduce((n, r) => n + r.filings, 0),
    entryLevel: rows.reduce((n, r) => n + r.entry, 0),
    topTitles: sorted[0]?.titles ?? [],
    employerNames: sorted.map((r) => r.name),
    families: [...fam.values()].map(({ weight: _, ...f }) => f).sort((a, b) => b.filings - a.filings),
  };
}

/** SQL for the "sponsors H-1B for this kind of role" filter. */
export const SPONSORS_SQL = `(SELECT COALESCE(SUM((h.families -> jobs.category ->> 'n')::int), 0) FROM companies c JOIN h1b_employers h ON h.key = ANY(c.h1b_keys)
  WHERE c.id = jobs.company_id) >= ${SPONSOR_MIN}`;

/**
 * The company's legal names in the H-1B data. Brands often file under a longer name ("Robinhood" files as
 * "ROBINHOOD MARKETS"), so names that start with the brand count too, the largest few by filings.
 */
export async function h1bNames(db: DB, name: string): Promise<string[] | undefined> {
  const key = h1bKey(name);
  if (key.length < 3) return undefined;
  const rows = await db.all<{ key: string }>(
    "SELECT key FROM h1b_employers WHERE key = ? OR key LIKE ? ORDER BY filings DESC LIMIT 5", [key, `${key} %`]);
  return rows.length ? rows.map((r) => r.key) : undefined;
}

