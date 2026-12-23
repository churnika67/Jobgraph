import DataLoader from "dataloader";
import type { DB } from "./db.js";

export type CompanyRow = { id: number; name: string; industry: string; hq_city: string };

/** One DataLoader set per request: batches the N lookups a nested query makes into one SQL query each. */
export function createLoaders(db: DB, userId: number | null = null) {
  const ids = (keys: readonly number[]) => [[...keys]];
  return {
    company: new DataLoader<number, CompanyRow | undefined>(async (keys) => {
      const rows = await db.all<CompanyRow>("SELECT * FROM companies WHERE id = ANY(?::int[])", ids(keys));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return keys.map((id) => byId.get(id));
    }),
    skills: new DataLoader<number, string[]>(async (keys) => {
      const rows = await db.all<{ job_id: number; skill: string }>(
        "SELECT job_id, skill FROM job_skills WHERE job_id = ANY(?::int[]) ORDER BY skill", ids(keys));
      const by = new Map<number, string[]>();
      for (const r of rows) by.set(r.job_id, [...(by.get(r.job_id) ?? []), r.skill]);
      return keys.map((id) => by.get(id) ?? []);
    }),
    userSkills: new DataLoader<number, Set<string>>(async (keys) => {
      const rows = await db.all<{ id: number; skills: string }>("SELECT id, skills FROM users WHERE id = ANY(?::int[])", ids(keys));
      const by = new Map(rows.map((r) => [r.id, new Set(r.skills ? r.skills.split(",") : [])]));
      return keys.map((id) => by.get(id) ?? new Set<string>());
    }),
    myStatus: new DataLoader<number, string | null>(async (keys) => {
      if (userId == null) return keys.map(() => null);
      const rows = await db.all<{ job_id: number; status: string }>(
        "SELECT job_id, status FROM applications WHERE user_id = ? AND job_id = ANY(?::int[])", [userId, [...keys]]);
      const by = new Map(rows.map((r) => [r.job_id, r.status]));
      return keys.map((id) => by.get(id) ?? null);
    }),
    applicationCount: new DataLoader<number, number>(async (keys) => {
      const rows = await db.all<{ job_id: number; n: number }>(
        "SELECT job_id, COUNT(*)::int AS n FROM applications WHERE job_id = ANY(?::int[]) GROUP BY job_id", ids(keys));
      const by = new Map(rows.map((r) => [r.job_id, r.n]));
      return keys.map((id) => by.get(id) ?? 0);
    }),
  };
}

/** The same interface without batching: one SQL query per call. Used only by the benchmark and its test. */
export function createNaiveLoaders(db: DB, userId: number | null = null): ReturnType<typeof createLoaders> {
  return {
    userSkills: {
      load: async (id: number) => {
        const r = await db.get<{ skills: string }>("SELECT skills FROM users WHERE id = ?", [id]);
        return new Set(r?.skills ? r.skills.split(",") : []);
      },
    },
    myStatus: {
      load: async (id: number) =>
        userId == null
          ? null
          : ((await db.get<{ status: string }>("SELECT status FROM applications WHERE user_id = ? AND job_id = ?", [userId, id]))?.status ?? null),
    },
    company: { load: (id: number) => db.get("SELECT * FROM companies WHERE id = ?", [id]) },
    skills: {
      load: async (id: number) =>
        (await db.all<{ skill: string }>("SELECT skill FROM job_skills WHERE job_id = ? ORDER BY skill", [id])).map((r) => r.skill),
    },
    applicationCount: {
      load: async (id: number) => (await db.get<{ n: number }>("SELECT COUNT(*)::int AS n FROM applications WHERE job_id = ?", [id]))!.n,
    },
  } as unknown as ReturnType<typeof createLoaders>;
}
