import type { DB } from "../db.js";
import { BOARDS, type Board } from "./sources.js";
import { fetchAdzuna, fetchAmazon, fetchAshby, fetchGreenhouse, fetchLever, fetchSmartRecruiters, fetchWorkday, type Fetch, type Keep } from "./boards.js";
import type { NormalizedJob } from "./normalize.js";
import { fillRequirements } from "../eligibility/fill.js";
import { h1bKey, h1bNames } from "../h1b.js";
import { ELSEWHERE } from "../search/companies.js";

export type ImportResult = { boards: number; seen: number; inserted: number; updated: number; closed: number; pruned: number; errors: string[] };

const BATCH = 100;

/** Writes one board's jobs: insert new ones, refresh changed ones, close the ones that disappeared. */
/** The company's address in JobGraph: the board token, or the tenant name for a Workday site. */
export const boardSlug = (b: Board) =>
  b.source === "workday" ? b.token.split("|")[0]
  : b.source === "adzuna" ? b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
  : b.token;

async function saveBoard(db: DB, board: Board, about: string, jobs: NormalizedJob[]) {
  return db.tx(async (t) => {
    const company = (await t.get<{ id: number }>(
      `INSERT INTO companies (name, slug, source, board_token, website, about, h1b_keys) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, website = EXCLUDED.website, h1b_keys = EXCLUDED.h1b_keys,
         about = CASE WHEN EXCLUDED.about <> '' THEN EXCLUDED.about ELSE companies.about END
       RETURNING id`,
      [board.name, boardSlug(board), board.source, board.token, board.website, about, board.h1b ?? [h1bKey(board.name)]],
    ))!;
    let inserted = 0;
    let updated = 0;
    for (let i = 0; i < jobs.length; i += BATCH) {
      const batch = jobs.slice(i, i + BATCH);
      const row = "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', now(), now())";
      const rows = await t.all<{ id: number; external_id: string; inserted: boolean }>(
        `INSERT INTO jobs (company_id, company_name, source, external_id, title, location, remote, department, employment_type, level, category,
           salary_min, salary_max, posted_at, apply_url, description_html, description_text, status, updated_at, last_seen_at)
         VALUES ${batch.map(() => row).join(", ")}
         ON CONFLICT (company_id, source, external_id) DO UPDATE SET
           title = EXCLUDED.title, company_name = EXCLUDED.company_name, location = EXCLUDED.location, remote = EXCLUDED.remote, department = EXCLUDED.department,
           employment_type = EXCLUDED.employment_type, level = EXCLUDED.level, category = EXCLUDED.category, salary_min = EXCLUDED.salary_min,
           salary_max = EXCLUDED.salary_max, apply_url = EXCLUDED.apply_url, description_html = EXCLUDED.description_html,
           description_text = EXCLUDED.description_text, status = 'OPEN', last_seen_at = now(), updated_at = now(),
           requirements = CASE WHEN jobs.description_text = EXCLUDED.description_text AND jobs.title = EXCLUDED.title THEN jobs.requirements END,
           reopened = jobs.reopened + CASE WHEN jobs.status = 'CLOSED' THEN 1 ELSE 0 END
         -- Rows that have not changed are left alone, so a daily refresh doesn't rewrite every job.
         WHERE jobs.status <> 'OPEN' OR jobs.title <> EXCLUDED.title OR jobs.company_name <> EXCLUDED.company_name OR jobs.location <> EXCLUDED.location
            OR jobs.description_text <> EXCLUDED.description_text OR jobs.apply_url IS DISTINCT FROM EXCLUDED.apply_url
            OR jobs.salary_max IS DISTINCT FROM EXCLUDED.salary_max OR jobs.department <> EXCLUDED.department
            OR jobs.category <> EXCLUDED.category OR jobs.level <> EXCLUDED.level
         RETURNING id, external_id, (xmax = 0) AS inserted`,
        batch.flatMap((j) => [company.id, board.name, board.source, j.externalId, j.title, j.location, j.remote, j.department, j.employmentType,
          j.level, j.category, j.salaryMin, j.salaryMax, j.postedAt, j.applyUrl, j.descriptionHtml, j.descriptionText]),
      );
      inserted += rows.filter((r) => r.inserted).length;
      updated += rows.filter((r) => !r.inserted).length; // only rows that changed come back
      const idByExternal = new Map(rows.map((r) => [r.external_id, r.id]));
      await t.run("DELETE FROM job_skills WHERE job_id = ANY(?::int[])", [rows.map((r) => r.id)]);
      const skillRows = batch.filter((j) => idByExternal.has(j.externalId)).flatMap((j) => j.skills.map((s) => [idByExternal.get(j.externalId), s]));
      if (skillRows.length)
        await t.run(`INSERT INTO job_skills (job_id, skill) VALUES ${skillRows.map(() => "(?, ?)").join(", ")} ON CONFLICT DO NOTHING`, skillRows.flat());
    }
    const closed = await t.run(
      "UPDATE jobs SET status = 'CLOSED', updated_at = now() WHERE company_id = ? AND source = ? AND status = 'OPEN' AND NOT (external_id = ANY(?::text[]))",
      [company.id, board.source, jobs.map((j) => j.externalId)],
    );
    return { inserted, updated, closed };
  });
}

/** Fetches one board from whichever feed it is on. */
export function fetchBoard(board: Board, fetchFn: Fetch, keep: Keep) {
  switch (board.source) {
    case "greenhouse": return fetchGreenhouse(board, fetchFn, keep);
    case "lever": return fetchLever(board, fetchFn);
    case "ashby": return fetchAshby(board, fetchFn, keep);
    case "smartrecruiters": return fetchSmartRecruiters(board, fetchFn, keep);
    case "workday": return fetchWorkday(board, fetchFn, keep);
    case "amazon": return fetchAmazon(board, fetchFn, keep);
    case "adzuna": return fetchAdzuna(board, fetchFn, keep);
  }
}

/** The built-in boards plus every board found by a company search. */
export async function allBoards(db: DB): Promise<Board[]> {
  const known = new Set(BOARDS.map((b) => b.token));
  const found = (await db.all<Board & { h1b: string[] | null }>("SELECT source, token, name, website, h1b FROM discovered_boards ORDER BY found_at"))
    .map((b) => ({ ...b, h1b: b.h1b ?? undefined }));
  const boards = [...BOARDS, ...found.filter((b) => !known.has(b.token))];
  // Big employers with no feed of their own come through Adzuna, when its free key is set.
  if (process.env.ADZUNA_APP_ID && process.env.ADZUNA_APP_KEY)
    for (const e of ELSEWHERE) {
      if (boards.some((b) => b.name.toLowerCase() === e.name.toLowerCase())) continue;
      boards.push({ source: "adzuna", token: `adzuna:${e.adzuna ?? e.name}`, name: e.name, website: "", h1b: await h1bNames(db, e.name) });
    }
  return boards;
}

/** Imports one board right away (a company found by search), outside the daily run. */
export async function importBoard(db: DB, board: Board, fetchFn: Fetch, keep: Keep) {
  const fetched = await fetchBoard(board, fetchFn, keep);
  const jobs = fetched.jobs.filter((j) => keep(j.title, j.department));
  const r = await saveBoard(db, board, fetched.about, jobs);
  await fillRequirements(db);
  return { jobs: jobs.length, ...r };
}

/** Imports every board. One failing board is recorded and skipped; it never stops the others. */
export async function importJobs(db: DB, opts: { boards?: Board[]; fetchFn?: Fetch; log?: (m: string) => void; keep?: Keep } = {}): Promise<ImportResult> {
  const keep = opts.keep ?? (() => true);
  const boards = opts.boards ?? await allBoards(db);
  const fetchFn = opts.fetchFn ?? (globalThis.fetch as unknown as Fetch);
  const log = opts.log ?? (() => {});
  const run = (await db.get<{ id: number }>("INSERT INTO import_runs DEFAULT VALUES RETURNING id"))!;
  const result: ImportResult = { boards: 0, seen: 0, inserted: 0, updated: 0, closed: 0, pruned: 0, errors: [] };
  for (const board of boards) {
    try {
      const fetched = await fetchBoard(board, fetchFn, keep);
      const about = fetched.about;
      const jobs = fetched.jobs.filter((j) => keep(j.title, j.department));
      // A board that suddenly returns nothing is more likely an outage than every job closing at once.
      if (fetched.jobs.length === 0) throw new Error("returned no jobs");
      const r = await saveBoard(db, board, about, jobs);
      result.boards++;
      result.seen += jobs.length;
      result.inserted += r.inserted;
      result.updated += r.updated;
      result.closed += r.closed;
      log(`${board.name}: ${jobs.length} jobs (${r.inserted} new, ${r.closed} closed)`);
    } catch (e) {
      result.errors.push(`${board.name}: ${e instanceof Error ? e.message : String(e)}`);
      log(`${board.name}: failed (${e instanceof Error ? e.message : e})`);
    }
  }
  result.pruned = await pruneJobs(db, keep);
  await fillRequirements(db);
  await db.run(
    "UPDATE import_runs SET finished_at = now(), boards = ?, seen = ?, inserted = ?, updated = ?, closed = ?, errors = ? WHERE id = ?",
    [result.boards, result.seen, result.inserted, result.updated, result.closed, result.errors.join("\n"), run.id],
  );
  return result;
}

/**
 * Deletes imported jobs nobody needs any more, to stay inside a free database: closed for over 30 days,
 * or closed and outside the roles JobGraph imports. Jobs someone applied to or saved are kept.
 */
export async function pruneJobs(db: DB, keep: Keep): Promise<number> {
  const closed = await db.all<{ id: number; title: string; department: string; old: boolean }>(
    `SELECT id, title, department, updated_at < now() - interval '30 days' AS old FROM jobs
     WHERE status = 'CLOSED' AND source <> 'employer'
       AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = jobs.id)
       AND NOT EXISTS (SELECT 1 FROM saved_jobs s WHERE s.job_id = jobs.id)`);
  const ids = closed.filter((j) => j.old || !keep(j.title, j.department)).map((j) => j.id);
  for (let i = 0; i < ids.length; i += 1000) await db.run("DELETE FROM jobs WHERE id = ANY(?::int[])", [ids.slice(i, i + 1000)]);
  return ids.length;
}

/** True when no import has finished in the last `hours` and none is running now. */
export async function importDue(db: DB, hours = 20): Promise<boolean> {
  const r = await db.get<{ recent: boolean; running: boolean }>(
    `SELECT
       EXISTS (SELECT 1 FROM import_runs WHERE finished_at > now() - make_interval(hours => ?)) AS recent,
       EXISTS (SELECT 1 FROM import_runs WHERE finished_at IS NULL AND started_at > now() - interval '30 minutes') AS running`,
    [hours],
  );
  if (r!.running) return false;
  if (!r!.recent) return true;
  // A board added since the last import is imported right away.
  const known = new Set((await db.all<{ slug: string }>("SELECT slug FROM companies WHERE source <> 'employer'")).map((c) => c.slug));
  return BOARDS.some((b) => !known.has(b.token));
}
