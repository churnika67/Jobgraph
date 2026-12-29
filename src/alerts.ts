import type { DB } from "./db.js";
import { searchWhere, type SavedSearchRow, type UserRow } from "./resolvers.js";

export type AlertResult = { searches: number; notified: number };

/**
 * Checks every saved search for jobs first seen since its last check. A search with new matches gets one
 * notification naming the newest job; `publish` delivers it live to anyone online. Runs after each import.
 */
export async function checkSavedSearches(db: DB, publish?: (userId: number, notification: unknown) => void): Promise<AlertResult> {
  const searches = await db.all<SavedSearchRow>("SELECT * FROM saved_searches ORDER BY id");
  const users = new Map<number, UserRow>();
  let notified = 0;
  for (const s of searches) {
    let user = users.get(s.user_id);
    if (!user) {
      user = (await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [s.user_id]))!;
      users.set(s.user_id, user);
    }
    // Jobs seen up to this moment are covered by this check; anything imported later waits for the next one.
    const { now } = (await db.get<{ now: string | Date }>("SELECT now() AS now"))!;
    const w = await searchWhere(db, s.query, user, s.eligible_only);
    const found = await db.all<{ id: number; title: string; company: string }>(
      `SELECT jobs.id, jobs.title, c.name AS company FROM jobs JOIN companies c ON c.id = jobs.company_id
       WHERE ${[...w.where, "jobs.first_seen_at > ?", "jobs.first_seen_at <= ?"].join(" AND ")}
       ORDER BY jobs.first_seen_at DESC, jobs.id DESC LIMIT 100`,
      [...w.params, s.last_checked_at, now],
    );
    await db.run("UPDATE saved_searches SET last_checked_at = ? WHERE id = ?", [now, s.id]);
    if (!found.length) continue;
    const top = found[0];
    const n = found.length >= 100 ? "100+" : String(found.length);
    const message = found.length === 1
      ? `New job for "${s.query}": ${top.title} at ${top.company}.`
      : `${n} new jobs for "${s.query}", including ${top.title} at ${top.company}.`;
    const row = await db.get(
      "INSERT INTO notifications (user_id, kind, message, job_id) VALUES (?, 'SAVED_SEARCH', ?, ?) RETURNING *",
      [s.user_id, message, top.id],
    );
    publish?.(s.user_id, row);
    notified++;
  }
  return { searches: searches.length, notified };
}
