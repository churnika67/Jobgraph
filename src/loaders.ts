import DataLoader from "dataloader";
import type { DB } from "./db.js";

export type CompanyRow = { id: number; name: string; industry: string; hq_city: string };

/** One DataLoader set per request: batches the N lookups a nested query makes into one SQL query each. */
export function createLoaders(db: DB, userId: number | null = null) {
  const inList = (n: number) => Array(n).fill("?").join(",");
  return {
    company: new DataLoader<number, CompanyRow | undefined>(async (ids) => {
      const rows = db.prepare(`SELECT * FROM companies WHERE id IN (${inList(ids.length)})`).all(...ids) as CompanyRow[];
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id));
    }),
    skills: new DataLoader<number, string[]>(async (jobIds) => {
      const rows = db.prepare(`SELECT job_id, skill FROM job_skills WHERE job_id IN (${inList(jobIds.length)}) ORDER BY skill`)
        .all(...jobIds) as { job_id: number; skill: string }[];
      const by = new Map<number, string[]>();
      for (const r of rows) by.set(r.job_id, [...(by.get(r.job_id) ?? []), r.skill]);
      return jobIds.map((id) => by.get(id) ?? []);
    }),
    myStatus: new DataLoader<number, string | null>(async (jobIds) => {
      if (userId == null) return jobIds.map(() => null);
      const rows = db.prepare(`SELECT job_id, status FROM applications WHERE user_id = ? AND job_id IN (${inList(jobIds.length)})`)
        .all(userId, ...jobIds) as { job_id: number; status: string }[];
      const by = new Map(rows.map((r) => [r.job_id, r.status]));
      return jobIds.map((id) => by.get(id) ?? null);
    }),
    applicationCount: new DataLoader<number, number>(async (jobIds) => {
      const rows = db.prepare(`SELECT job_id, COUNT(*) AS n FROM applications WHERE job_id IN (${inList(jobIds.length)}) GROUP BY job_id`)
        .all(...jobIds) as { job_id: number; n: number }[];
      const by = new Map(rows.map((r) => [r.job_id, r.n]));
      return jobIds.map((id) => by.get(id) ?? 0);
    }),
  };
}

/** The same interface without batching: one SQL query per call. Used only by the benchmark. */
export function createNaiveLoaders(db: DB, userId: number | null = null): ReturnType<typeof createLoaders> {
  return {
    myStatus: {
      load: async (id: number) =>
        userId == null
          ? null
          : ((db.prepare("SELECT status FROM applications WHERE user_id = ? AND job_id = ?").get(userId, id) as { status: string } | undefined)?.status ?? null),
    },
    company: { load: async (id: number) => db.prepare("SELECT * FROM companies WHERE id = ?").get(id) },
    skills: {
      load: async (id: number) =>
        (db.prepare("SELECT skill FROM job_skills WHERE job_id = ? ORDER BY skill").all(id) as { skill: string }[]).map((r) => r.skill),
    },
    applicationCount: {
      load: async (id: number) => (db.prepare("SELECT COUNT(*) AS n FROM applications WHERE job_id = ?").get(id) as { n: number }).n,
    },
  } as unknown as ReturnType<typeof createLoaders>;
}
