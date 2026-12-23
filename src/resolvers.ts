import { GraphQLError } from "graphql";
import { z } from "zod";
import type { DB } from "./db.js";
import type { createLoaders } from "./loaders.js";
import { signToken, verifyPassword } from "./auth.js";
import { parseWithRules } from "./search/rules.js";
import type { JobFilter } from "./search/vocab.js";
import type { PubSub } from "./pubsub.js";
import type { RateLimiter } from "./limits.js";

export type Context = {
  db: DB;
  userId: number | null;
  loaders: ReturnType<typeof createLoaders>;
  pubsub: PubSub;
  rateLimiter: RateLimiter;
  llmParser: ((query: string) => Promise<JobFilter>) | undefined;
};

type JobRow = { id: number; company_id: number; title: string; location: string; remote: number; salary_min: number; salary_max: number; posted_at: string };
type AppRow = { id: number; user_id: number; job_id: number; status: string; notes: string; applied_at: string };
type UserRow = { id: number; name: string; email: string; password_hash: string; skills: string };

export const MAX_PAGE_SIZE = 50;

/** Status changes a candidate can make. Final states cannot be reopened. */
const ALLOWED: Record<string, string[]> = {
  APPLIED: ["INTERVIEW", "REJECTED"],
  INTERVIEW: ["OFFER", "REJECTED"],
  OFFER: [],
  REJECTED: [],
};

const err = (message: string, code: string) => new GraphQLError(message, { extensions: { code } });

function limit(ctx: Context, userId: number) {
  if (!ctx.rateLimiter.take(userId)) throw err("Too many changes. Try again in a minute.", "RATE_LIMITED");
}

function requireUser(ctx: Context): number {
  if (ctx.userId == null) throw err("Sign in to do this.", "UNAUTHENTICATED");
  return ctx.userId;
}

const encodeCursor = (id: number) => Buffer.from(`job:${id}`).toString("base64url");
function decodeCursor(cursor: string): number {
  const raw = Buffer.from(cursor, "base64url").toString();
  const id = Number(raw.replace(/^job:/, ""));
  if (!raw.startsWith("job:") || !Number.isInteger(id)) throw err("Invalid cursor.", "BAD_USER_INPUT");
  return id;
}

const filterSchema = z
  .object({
    titleContains: z.string().max(100).nullish(),
    location: z.string().max(100).nullish(),
    remote: z.boolean().nullish(),
    minSalary: z.number().int().min(0).nullish(),
    skill: z.string().max(50).nullish(),
  })
  .nullish();

function pageJobs(db: DB, where: string[], params: unknown[], first: number, after?: string | null) {
  if (first < 1 || first > MAX_PAGE_SIZE) throw err(`first must be between 1 and ${MAX_PAGE_SIZE}.`, "BAD_USER_INPUT");
  const base = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalCount = (db.prepare(`SELECT COUNT(*) AS n FROM jobs ${base}`).get(...params) as { n: number }).n;
  const pageWhere = [...where];
  const pageParams = [...params];
  if (after) {
    pageWhere.push("jobs.id > ?");
    pageParams.push(decodeCursor(after));
  }
  const rows = db
    .prepare(`SELECT * FROM jobs ${pageWhere.length ? `WHERE ${pageWhere.join(" AND ")}` : ""} ORDER BY jobs.id LIMIT ?`)
    .all(...pageParams, first + 1) as JobRow[];
  const page = rows.slice(0, first);
  return {
    edges: page.map((node) => ({ cursor: encodeCursor(node.id), node })),
    pageInfo: { endCursor: page.length ? encodeCursor(page[page.length - 1].id) : null, hasNextPage: rows.length > first },
    totalCount,
  };
}

function listJobs(ctx: Context, rawFilter: unknown, first: number, after?: string | null) {
  const parsed = filterSchema.safeParse(rawFilter);
  if (!parsed.success) throw err(parsed.error.issues[0].message, "BAD_USER_INPUT");
  const f = parsed.data ?? {};
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.titleContains) { where.push("title LIKE ?"); params.push(`%${f.titleContains}%`); }
  if (f.location) { where.push("location = ?"); params.push(f.location); }
  if (f.remote != null) { where.push("remote = ?"); params.push(f.remote ? 1 : 0); }
  if (f.minSalary != null) { where.push("salary_max >= ?"); params.push(f.minSalary); }
  if (f.skill) { where.push("EXISTS (SELECT 1 FROM job_skills s WHERE s.job_id = jobs.id AND s.skill = ?)"); params.push(f.skill); }
  return pageJobs(ctx.db, where, params, first, after);
}

function getOwnedApplication(ctx: Context, id: string): AppRow {
  const userId = requireUser(ctx);
  const app = ctx.db.prepare("SELECT * FROM applications WHERE id = ?").get(Number(id)) as AppRow | undefined;
  if (!app) throw err("Application not found.", "NOT_FOUND");
  if (app.user_id !== userId) throw err("You can only change your own applications.", "FORBIDDEN");
  return app;
}

export const resolvers = {
  Query: {
    me: (_: unknown, __: unknown, ctx: Context) =>
      ctx.userId == null ? null : ctx.db.prepare("SELECT * FROM users WHERE id = ?").get(ctx.userId),
    job: (_: unknown, { id }: { id: string }, ctx: Context) => ctx.db.prepare("SELECT * FROM jobs WHERE id = ?").get(Number(id)) ?? null,
    jobs: (_: unknown, args: { filter?: unknown; first: number; after?: string | null }, ctx: Context) =>
      listJobs(ctx, args.filter, args.first, args.after),
    searchJobs: async (_: unknown, args: { query: string; first: number; after?: string | null }, ctx: Context) => {
      const query = args.query.trim();
      if (!query || query.length > 300) throw err("Search must be 1 to 300 characters.", "BAD_USER_INPUT");
      let parser = "rules";
      let filter: JobFilter;
      if (ctx.llmParser) {
        try {
          filter = await ctx.llmParser(query);
          parser = "llm";
        } catch {
          filter = parseWithRules(query);
          parser = "rules-fallback";
        }
      } else {
        filter = parseWithRules(query);
      }
      return { parser, filter, jobs: listJobs(ctx, filter, args.first, args.after) };
    },
    companies: (_: unknown, __: unknown, ctx: Context) => ctx.db.prepare("SELECT * FROM companies ORDER BY name").all(),
    pipeline: (_: unknown, __: unknown, ctx: Context) => {
      const userId = requireUser(ctx);
      const rows = ctx.db.prepare("SELECT status, COUNT(*) AS n FROM applications WHERE user_id = ? GROUP BY status").all(userId) as { status: string; n: number }[];
      const by = new Map(rows.map((r) => [r.status, r.n]));
      return Object.keys(ALLOWED).map((status) => ({ status, count: by.get(status) ?? 0 }));
    },
  },

  Mutation: {
    login: (_: unknown, { email, password }: { email: string; password: string }, ctx: Context) => {
      const user = ctx.db.prepare("SELECT * FROM users WHERE email = ?").get(email.toLowerCase()) as UserRow | undefined;
      if (!user || !verifyPassword(password, user.password_hash)) throw err("Wrong email or password.", "UNAUTHENTICATED");
      return { token: signToken(user.id), user };
    },
    applyToJob: (_: unknown, { jobId, notes }: { jobId: string; notes?: string | null }, ctx: Context) => {
      const userId = requireUser(ctx);
      limit(ctx, userId);
      if (notes && notes.length > 1000) throw err("Notes must be 1,000 characters or fewer.", "BAD_USER_INPUT");
      const job = ctx.db.prepare("SELECT id FROM jobs WHERE id = ?").get(Number(jobId));
      if (!job) throw err("Job not found.", "NOT_FOUND");
      const exists = ctx.db.prepare("SELECT id FROM applications WHERE user_id = ? AND job_id = ?").get(userId, Number(jobId));
      if (exists) throw err("You already applied to this job.", "BAD_USER_INPUT");
      const info = ctx.db
        .prepare("INSERT INTO applications (user_id, job_id, status, notes, applied_at) VALUES (?, ?, 'APPLIED', ?, ?)")
        .run(userId, Number(jobId), notes ?? "", new Date().toISOString().slice(0, 10));
      const created = ctx.db.prepare("SELECT * FROM applications WHERE id = ?").get(info.lastInsertRowid) as AppRow;
      ctx.pubsub.publish("applicationUpdated", userId, created);
      return created;
    },
    updateApplicationStatus: (_: unknown, { id, status }: { id: string; status: string }, ctx: Context) => {
      const app = getOwnedApplication(ctx, id);
      limit(ctx, app.user_id);
      if (!ALLOWED[app.status].includes(status))
        throw err(`Cannot move an application from ${app.status} to ${status}.`, "BAD_USER_INPUT");
      ctx.db.prepare("UPDATE applications SET status = ? WHERE id = ?").run(status, app.id);
      const updated = { ...app, status };
      ctx.pubsub.publish("applicationUpdated", app.user_id, updated);
      return updated;
    },
    withdrawApplication: (_: unknown, { id }: { id: string }, ctx: Context) => {
      const app = getOwnedApplication(ctx, id);
      limit(ctx, app.user_id);
      ctx.db.prepare("DELETE FROM applications WHERE id = ?").run(app.id);
      return true;
    },
  },

  Subscription: {
    applicationUpdated: {
      // Each user listens on their own topic, so nobody receives another user's updates.
      subscribe: (_: unknown, __: unknown, ctx: Context) => ctx.pubsub.subscribe("applicationUpdated", requireUser(ctx)),
      resolve: (payload: AppRow) => payload,
    },
  },

  User: {
    skills: (u: UserRow) => (u.skills ? u.skills.split(",") : []),
    applications: (u: UserRow, { status }: { status?: string }, ctx: Context) => {
      if (ctx.userId !== u.id) throw err("You can only see your own applications.", "FORBIDDEN");
      return status
        ? ctx.db.prepare("SELECT * FROM applications WHERE user_id = ? AND status = ? ORDER BY applied_at DESC, id").all(u.id, status)
        : ctx.db.prepare("SELECT * FROM applications WHERE user_id = ? ORDER BY applied_at DESC, id").all(u.id);
    },
  },

  Company: {
    hqCity: (c: { hq_city: string }) => c.hq_city,
    jobs: (c: { id: number }, args: { first: number; after?: string | null }, ctx: Context) =>
      pageJobs(ctx.db, ["company_id = ?"], [c.id], args.first, args.after),
  },

  Job: {
    remote: (j: JobRow) => j.remote === 1,
    salaryMin: (j: JobRow) => j.salary_min,
    salaryMax: (j: JobRow) => j.salary_max,
    postedAt: (j: JobRow) => j.posted_at,
    company: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.company.load(j.company_id),
    skills: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.skills.load(j.id),
    applicationCount: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.applicationCount.load(j.id),
    myStatus: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.myStatus.load(j.id),
    matchScore: async (j: JobRow, _: unknown, ctx: Context) => {
      if (ctx.userId == null) return null;
      const user = ctx.db.prepare("SELECT skills FROM users WHERE id = ?").get(ctx.userId) as { skills: string };
      const mine = new Set(user.skills.split(","));
      const needed = await ctx.loaders.skills.load(j.id);
      if (!needed.length) return 0;
      return Math.round((needed.filter((s) => mine.has(s)).length / needed.length) * 100) / 100;
    },
  },

  Application: {
    appliedAt: (a: AppRow) => a.applied_at,
    job: (a: AppRow, _: unknown, ctx: Context) => ctx.db.prepare("SELECT * FROM jobs WHERE id = ?").get(a.job_id),
  },
};
