import type { DB } from "../db.js";
import type { Board } from "../ingest/sources.js";
import type { Fetch, Keep } from "../ingest/boards.js";
import { boardSlug, importBoard } from "../ingest/run.js";
import { SKILL_NAMES } from "../ingest/normalize.js";
import { parseWithRules } from "./rules.js";
import { forgetCompanies } from "./companies.js";
import { h1bNames } from "../h1b.js";

/**
 * Big employers whose jobs are on a feed that can't be found by guessing a name: amazon.jobs, and Workday
 * sites (their address has a server number and a site name in it). Imported the first time someone searches them.
 */
export const KNOWN_FEEDS: { aliases: string[]; board: Board }[] = [
  { aliases: ["amazon", "aws", "amazon web services"], board: { source: "amazon", token: "amazon", name: "Amazon", website: "https://www.amazon.jobs",
    h1b: ["AMAZON COM SERVICES", "AMAZON WEB SERVICES", "AMAZON DEVELOPMENT CENTER U S", "AMAZON DATA SERVICES", "AMAZON ADVERTISING"] } },
  { aliases: ["salesforce", "slack", "tableau", "mulesoft"], board: { source: "workday", token: "salesforce|wd12|External_Career_Site", name: "Salesforce", website: "https://careers.salesforce.com" } },
];

// Words that describe a job rather than name a company, so a search like "remote python" never probes for a company called "python".
const GENERIC = new Set([
  ...SKILL_NAMES.map((s) => s.toLowerCase()),
  ...("sde swe sdet software engineer engineers engineering developer developers data scientist science analyst analytics machine learning ml ai llm " +
  "backend frontend front back end full stack fullstack web mobile ios android cloud devops sre security cyber network networking systems " +
  "system platform infrastructure infra qa test testing quality it support help desk research researcher product design designer manager " +
  "management lead senior junior staff principal intern internship co op coop new grad graduate entry level remote hybrid onsite job jobs " +
  "role roles position positions opening openings career careers hiring company companies apply application work us usa united states " +
  "america city state summer fall spring winter 2025 2026 2027 2028 full time part contract sponsorship sponsor visa h1b opt cpt " +
  "solutions architect consultant technician administrator admin database databases sql python java javascript typescript react node " +
  "go golang rust c cpp embedded firmware hardware electrical mechanical robotics automation business intelligence bi operations ops " +
  "the a an and or of in at for with near me best top good high paying new york san francisco seattle austin boston chicago")
    .split(" "),
]);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The company name a search might mean: the leading words left once the job words are taken out.
 * "goldman sachs software" gives ["goldman sachs"]. Shorter prefixes are not tried, because
 * "capital one" must not land on a different company called "Capital".
 */
export function candidatePhrases(query: string): string[] {
  const q = ` ${norm(query)} `;
  const known = KNOWN_FEEDS.flatMap((k) => k.aliases).filter((a) => q.includes(` ${a} `)).sort((a, b) => b.length - a.length)[0];
  if (known) return [known];
  const words = norm(parseWithRules(query).keywords ?? "").split(" ").filter(Boolean);
  const lead: string[] = [];
  for (const w of words) {
    if (GENERIC.has(w) || /^\d+k?$/.test(w)) break;
    lead.push(w);
    if (lead.length === 3) break;
  }
  const phrase = lead.join(" ");
  return phrase.replace(/ /g, "").length >= 3 ? [phrase] : [];
}

type Found = { board: Board; jobs: number };
const title = (p: string) => p.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** Asks each public job feed whether it has a board under this name. Returns the one with the most jobs. */
async function probe(phrase: string, fetchFn: Fetch): Promise<Found | null> {
  const known = KNOWN_FEEDS.find((k) => k.aliases.includes(phrase));
  if (known) return { board: known.board, jobs: 1 };
  const slugs = [...new Set([phrase.replace(/ /g, ""), phrase.replace(/ /g, "-")])];
  const get = async (url: string) => {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
      return res.ok ? await res.json() : null;
    } catch { return null; }
  };
  const tries = slugs.flatMap((slug): Promise<Found | null>[] => [
    (async () => {
      const [b, list] = await Promise.all([get(`https://boards-api.greenhouse.io/v1/boards/${slug}`), get(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`)]);
      // The board's own name must contain the words searched, so "scale" can't land on an unrelated board.
      if (!b?.name || !list?.jobs?.length || !norm(b.name).replace(/ /g, "").includes(phrase.replace(/ /g, ""))) return null;
      return { board: { source: "greenhouse", token: slug, name: b.name.trim(), website: "" }, jobs: list.jobs.length };
    })(),
    (async () => {
      const list = await get(`https://api.lever.co/v0/postings/${slug}?mode=json`);
      return Array.isArray(list) && list.length ? { board: { source: "lever", token: slug, name: title(phrase), website: "" }, jobs: list.length } : null;
    })(),
    (async () => {
      const b = await get(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
      return b?.jobs?.length ? { board: { source: "ashby", token: slug, name: title(phrase), website: "" }, jobs: b.jobs.length } : null;
    })(),
    (async () => {
      const b = await get(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=1`);
      return b?.totalFound ? { board: { source: "smartrecruiters", token: slug, name: title(phrase), website: "" }, jobs: b.totalFound } : null;
    })(),
  ]);
  const hits = (await Promise.all(tries)).filter((x): x is Found => !!x);
  return hits.sort((a, b) => b.jobs - a.jobs)[0] ?? null;
}

export type Lookup = { status: "FOUND" | "NOT_FOUND"; name: string | null; slug: string | null; jobs: number };

let running = 0;

/**
 * Finds the company a search names on the public job feeds, imports its jobs, and remembers the board so
 * the daily import keeps it fresh. A name that found nothing is not probed again for a day.
 */
export async function lookupCompany(db: DB, query: string, opts: { fetchFn?: Fetch; keep: Keep }): Promise<Lookup> {
  const fetchFn = opts.fetchFn ?? (globalThis.fetch as unknown as Fetch);
  const none: Lookup = { status: "NOT_FOUND", name: null, slug: null, jobs: 0 };
  if (running >= 2) throw new Error("Too many company lookups at once. Try again in a few seconds.");
  running++;
  try {
    for (const phrase of candidatePhrases(query)) {
      const seen = await db.get<{ token: string | null; fresh: boolean }>(
        "SELECT token, checked_at > now() - interval '1 day' AS fresh FROM company_lookups WHERE phrase = ?", [phrase]);
      if (seen?.fresh && !seen.token) continue;
      const found = await probe(phrase, fetchFn);
      await db.run(
        "INSERT INTO company_lookups (phrase, token) VALUES (?, ?) ON CONFLICT (phrase) DO UPDATE SET token = EXCLUDED.token, checked_at = now()",
        [phrase, found?.board.token ?? null]);
      if (!found) continue;
      found.board.h1b ??= await h1bNames(db, found.board.name);
      const r = await importBoard(db, found.board, fetchFn, opts.keep);
      await db.run(
        "INSERT INTO discovered_boards (token, source, name, website, h1b) VALUES (?, ?, ?, ?, ?) ON CONFLICT (token) DO NOTHING",
        [found.board.token, found.board.source, found.board.name, found.board.website, found.board.h1b ?? null]);
      forgetCompanies();
      return { status: "FOUND", name: found.board.name, slug: boardSlug(found.board), jobs: r.jobs };
    }
    return none;
  } finally {
    running--;
  }
}
