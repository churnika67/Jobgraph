import DataLoader from "dataloader";
import type { DB } from "./db.js";
import { extractSkills } from "./ingest/normalize.js";
import { mergeSponsorship, type Sponsorship } from "./h1b.js";

export type CompanyRow = { id: number; name: string; slug: string; website: string | null; about: string; source: string };
export type AppRow = { id: number; user_id: number; job_id: number; status: string; kind: string; notes: string; applied_at: string; updated_at: string };

/** One DataLoader set per request: batches the N lookups a nested query makes into one SQL query each. */
export function createLoaders(db: DB, userId: number | null = null, opts: { batch?: boolean } = {}) {
  const o = { batch: opts.batch ?? true, cache: opts.batch ?? true };
  const ids = (keys: readonly number[]) => [[...keys]];
  const byKey = <R, K extends keyof R>(rows: R[], key: K) => new Map(rows.map((r) => [r[key] as unknown as number, r]));
  return {
    company: new DataLoader<number, CompanyRow | undefined>(async (keys) => {
      const m = byKey(await db.all<CompanyRow>("SELECT id, name, slug, website, about, source FROM companies WHERE id = ANY(?::int[])", ids(keys)), "id");
      return keys.map((id) => m.get(id));
    }, o),
    openJobs: new DataLoader<number, number>(async (keys) => {
      const rows = await db.all<{ company_id: number; n: number }>(
        "SELECT company_id, COUNT(*)::int AS n FROM jobs WHERE status = 'OPEN' AND company_id = ANY(?::int[]) GROUP BY company_id", ids(keys));
      const m = new Map(rows.map((r) => [r.company_id, r.n]));
      return keys.map((id) => m.get(id) ?? 0);
    }, o),
    skills: new DataLoader<number, string[]>(async (keys) => {
      const rows = await db.all<{ job_id: number; skill: string }>(
        "SELECT job_id, skill FROM job_skills WHERE job_id = ANY(?::int[]) ORDER BY skill", ids(keys));
      const by = new Map<number, string[]>();
      for (const r of rows) by.set(r.job_id, [...(by.get(r.job_id) ?? []), r.skill]);
      return keys.map((id) => by.get(id) ?? []);
    }, o),
    description: new DataLoader<number, { html: string; text: string }>(async (keys) => {
      const m = byKey(await db.all<{ id: number; html: string; text: string }>(
        "SELECT id, description_html AS html, description_text AS text FROM jobs WHERE id = ANY(?::int[])", ids(keys)), "id");
      return keys.map((id) => m.get(id) ?? { html: "", text: "" });
    }, o),
    /** The signed-in user's skills: what their profile lists plus what their resume mentions. */
    userSkills: new DataLoader<number, Set<string>>(async (keys) => {
      const rows = await db.all<{ id: number; skills: string; resume_text: string | null }>(
        "SELECT id, skills, resume_text FROM users WHERE id = ANY(?::int[])", ids(keys));
      const by = new Map(rows.map((r) => [r.id, new Set([...(r.skills ? r.skills.split(",") : []), ...extractSkills("", r.resume_text ?? "")])]));
      return keys.map((id) => by.get(id) ?? new Set<string>());
    }, o),
    myApplication: new DataLoader<number, AppRow | null>(async (keys) => {
      if (userId == null) return keys.map(() => null);
      const m = byKey(await db.all<AppRow>("SELECT * FROM applications WHERE user_id = ? AND job_id = ANY(?::int[])", [userId, [...keys]]), "job_id");
      return keys.map((id) => m.get(id) ?? null);
    }, o),
    saved: new DataLoader<number, boolean>(async (keys) => {
      if (userId == null) return keys.map(() => false);
      const rows = await db.all<{ job_id: number }>("SELECT job_id FROM saved_jobs WHERE user_id = ? AND job_id = ANY(?::int[])", [userId, [...keys]]);
      const s = new Set(rows.map((r) => r.job_id));
      return keys.map((id) => s.has(id));
    }, o),
    // Earlier postings of the same role (same company, title and place) that closed before this one appeared.
    reposts: new DataLoader<number, number>(async (keys) => {
      const rows = await db.all<{ id: number; n: number }>(
        `SELECT j.id, COUNT(o.id)::int AS n FROM jobs j
           JOIN jobs o ON o.company_id = j.company_id AND lower(o.title) = lower(j.title) AND o.location = j.location
            AND o.status = 'CLOSED' AND o.id <> j.id AND o.first_seen_at < j.first_seen_at
         WHERE j.id = ANY(?::int[]) GROUP BY j.id`, ids(keys));
      const m = new Map(rows.map((r) => [r.id, r.n]));
      return keys.map((id) => m.get(id) ?? 0);
    }, o),
    // H-1B filings by company, summed over the legal names it files under.
    sponsorship: new DataLoader<number, Sponsorship>(async (keys) => {
      const rows = await db.all<{ id: number; name: string; filings: number; entry: number; titles: string[]; families: any }>(
        `SELECT c.id, h.name, h.filings, h.entry, h.titles, h.families FROM companies c JOIN h1b_employers h ON h.key = ANY(c.h1b_keys)
         WHERE c.id = ANY(?::int[])`, ids(keys));
      const by = new Map<number, typeof rows>();
      for (const r of rows) by.set(r.id, [...(by.get(r.id) ?? []), r]);
      return keys.map((id) => mergeSponsorship(by.get(id) ?? []));
    }, o),
    applicationCount: new DataLoader<number, number>(async (keys) => {
      const rows = await db.all<{ job_id: number; n: number }>(
        "SELECT job_id, COUNT(*)::int AS n FROM applications WHERE job_id = ANY(?::int[]) GROUP BY job_id", ids(keys));
      const by = new Map(rows.map((r) => [r.job_id, r.n]));
      return keys.map((id) => by.get(id) ?? 0);
    }, o),
  };
}

export type Loaders = ReturnType<typeof createLoaders>;

/** The same interface without batching: one SQL query per lookup. Used only by the benchmark and its test. */
export function createNaiveLoaders(db: DB, userId: number | null = null): Loaders {
  return createLoaders(db, userId, { batch: false });
}
