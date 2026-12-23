import type { DB } from "../db.js";
import { EXTRACTOR_VERSION, extractRequirements } from "./extract.js";

/**
 * Reads the rules of every job that has none yet, or was read by an older version of the extractor.
 * Runs after each import and at start-up, in batches so memory stays flat on a small server.
 */
export async function fillRequirements(db: DB, batch = 500): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await db.all<{ id: number; title: string; description_text: string }>(
      `SELECT id, title, description_text FROM jobs WHERE requirements IS NULL OR (requirements ->> 'v')::int <> ? ORDER BY id LIMIT ?`,
      [EXTRACTOR_VERSION, batch],
    );
    if (!rows.length) return total;
    await db.run(
      `UPDATE jobs SET requirements = x.r::jsonb FROM unnest(?::int[], ?::text[]) AS x(id, r) WHERE jobs.id = x.id`,
      [rows.map((r) => r.id), rows.map((r) => JSON.stringify(extractRequirements(r.description_text ?? "", r.title)))],
    );
    total += rows.length;
  }
}
