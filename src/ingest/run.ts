import type { DB } from "../db.js";
import { BOARDS, type Board } from "./sources.js";
import { fetchGreenhouse, fetchLever, type Fetch } from "./boards.js";
import type { NormalizedJob } from "./normalize.js";
import { fillRequirements } from "../eligibility/fill.js";
import { h1bKey } from "../h1b.js";

export type ImportResult = { boards: number; seen: number; inserted: number; updated: number; closed: number; errors: string[] };

const BATCH = 100;

/** Writes one board's jobs: insert new ones, refresh changed ones, close the ones that disappeared. */
async function saveBoard(db: DB, board: Board, about: string, jobs: NormalizedJob[]) {
  return db.tx(async (t) => {
    const company = (await t.get<{ id: number }>(
      `INSERT INTO companies (name, slug, source, board_token, website, about, h1b_keys) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, website = EXCLUDED.website, h1b_keys = EXCLUDED.h1b_keys,
         about = CASE WHEN EXCLUDED.about <> '' THEN EXCLUDED.about ELSE companies.about END
       RETURNING id`,
      [board.name, board.token, board.source, board.token, board.website, about, board.h1b ?? [h1bKey(board.name)]],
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

/** Imports every board. One failing board is recorded and skipped; it never stops the others. */
export async function importJobs(db: DB, opts: { boards?: Board[]; fetchFn?: Fetch; log?: (m: string) => void } = {}): Promise<ImportResult> {
  const boards = opts.boards ?? BOARDS;
  const fetchFn = opts.fetchFn ?? (globalThis.fetch as unknown as Fetch);
  const log = opts.log ?? (() => {});
  const run = (await db.get<{ id: number }>("INSERT INTO import_runs DEFAULT VALUES RETURNING id"))!;
  const result: ImportResult = { boards: 0, seen: 0, inserted: 0, updated: 0, closed: 0, errors: [] };
  for (const board of boards) {
    try {
      const { about, jobs } = board.source === "greenhouse" ? await fetchGreenhouse(board, fetchFn) : await fetchLever(board, fetchFn);
      // A board that suddenly returns nothing is more likely an outage than every job closing at once.
      if (jobs.length === 0) throw new Error("returned no jobs");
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
  await fillRequirements(db);
  await db.run(
    "UPDATE import_runs SET finished_at = now(), boards = ?, seen = ?, inserted = ?, updated = ?, closed = ?, errors = ? WHERE id = ?",
    [result.boards, result.seen, result.inserted, result.updated, result.closed, result.errors.join("\n"), run.id],
  );
  return result;
}

/** True when no import has finished in the last `hours` and none is running now. */
export async function importDue(db: DB, hours = 20): Promise<boolean> {
  const r = await db.get<{ recent: boolean; running: boolean }>(
    `SELECT
       EXISTS (SELECT 1 FROM import_runs WHERE finished_at > now() - make_interval(hours => ?)) AS recent,
       EXISTS (SELECT 1 FROM import_runs WHERE finished_at IS NULL AND started_at > now() - interval '30 minutes') AS running`,
    [hours],
  );
  return !r!.recent && !r!.running;
}
