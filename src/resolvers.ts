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

type JobRow = { id: number; company_id: number; title: string; location: string; remote: boolean; salary_min: number; salary_max: number; posted_at: string };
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

async function pageJobs(db: DB, where: string[], params: unknown[], first: number, after?: string | null) {
  if (first < 1 || first > MAX_PAGE_SIZE) throw err(`first must be between 1 and ${MAX_PAGE_SIZE}.`, "BAD_USER_INPUT");
  const base = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalCount = (await db.get<{ n: number }>(`SELECT COUNT(*)::int AS n FROM jobs ${base}`, params))!.n;
  const pageWhere = [...where];
  const pageParams = [...params];
  if (after) {
    pageWhere.push("jobs.id > ?");
    pageParams.push(decodeCursor(after));
  }
  const rows = await db.all<JobRow>(
    `SELECT * FROM jobs ${pageWhere.length ? `WHERE ${pageWhere.join(" AND ")}` : ""} ORDER BY jobs.id LIMIT ?`,
    [...pageParams, first + 1],
  );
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
  if (f.titleContains) { where.push("title ILIKE ?"); params.push(`%${f.titleContains}%`); }
  if (f.location) { where.push("location = ?"); params.push(f.location); }
  if (f.remote != null) { where.push("remote = ?"); params.push(f.remote); }
  if (f.minSalary != null) { where.push("salary_max >= ?"); params.push(f.minSalary); }
  if (f.skill) { where.push("EXISTS (SELECT 1 FROM job_skills s WHERE s.job_id = jobs.id AND s.skill = ?)"); params.push(f.skill); }
  return pageJobs(ctx.db, where, params, first, after);
}

const toId = (id: string) => {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647) throw err("Invalid id.", "BAD_USER_INPUT");
  return n;
};

async function getOwnedApplication(ctx: Context, id: string): Promise<AppRow> {
  const userId = requireUser(ctx);
  const app = await ctx.db.get<AppRow>("SELECT * FROM applications WHERE id = ?", [toId(id)]);
  if (!app) throw err("Application not found.", "NOT_FOUND");
  if (app.user_id !== userId) throw err("You can only change your own applications.", "FORBIDDEN");
  return app;
}

export const resolvers = {
  Query: {
    me: async (_: unknown, __: unknown, ctx: Context) =>
      ctx.userId == null ? null : ((await ctx.db.get("SELECT * FROM users WHERE id = ?", [ctx.userId])) ?? null),
    job: async (_: unknown, { id }: { id: string }, ctx: Context) => (await ctx.db.get("SELECT * FROM jobs WHERE id = ?", [toId(id)])) ?? null,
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
      return { parser, filter, jobs: await listJobs(ctx, filter, args.first, args.after) };
    },
    companies: (_: unknown, __: unknown, ctx: Context) => ctx.db.all("SELECT * FROM companies ORDER BY name"),
    pipeline: async (_: unknown, __: unknown, ctx: Context) => {
      const userId = requireUser(ctx);
      const rows = await ctx.db.all<{ status: string; n: number }>(
        "SELECT status, COUNT(*)::int AS n FROM applications WHERE user_id = ? GROUP BY status", [userId]);
      const by = new Map(rows.map((r) => [r.status, r.n]));
      return Object.keys(ALLOWED).map((status) => ({ status, count: by.get(status) ?? 0 }));
    },
  },

  Mutation: {
    login: async (_: unknown, { email, password }: { email: string; password: string }, ctx: Context) => {
      const user = await ctx.db.get<UserRow>("SELECT * FROM users WHERE email = ?", [email.trim().toLowerCase()]);
      if (!user || !verifyPassword(password, user.password_hash)) throw err("Wrong email or password.", "UNAUTHENTICATED");
      return { token: signToken(user.id), user };
    },
    applyToJob: async (_: unknown, { jobId, notes }: { jobId: string; notes?: string | null }, ctx: Context) => {
      const userId = requireUser(ctx);
      limit(ctx, userId);
      if (notes && notes.length > 1000) throw err("Notes must be 1,000 characters or fewer.", "BAD_USER_INPUT");
      const job = await ctx.db.get("SELECT id FROM jobs WHERE id = ?", [toId(jobId)]);
      if (!job) throw err("Job not found.", "NOT_FOUND");
      // The UNIQUE (user_id, job_id) constraint decides duplicates, so two clicks at once can't both apply.
      const created = await ctx.db.get<AppRow>(
        `INSERT INTO applications (user_id, job_id, status, notes, applied_at) VALUES (?, ?, 'APPLIED', ?, CURRENT_DATE)
         ON CONFLICT (user_id, job_id) DO NOTHING RETURNING *`,
        [userId, toId(jobId), notes ?? ""],
      );
      if (!created) throw err("You already applied to this job.", "BAD_USER_INPUT");
      ctx.pubsub.publish("applicationUpdated", userId, created);
      return created;
    },
    updateApplicationStatus: async (_: unknown, { id, status }: { id: string; status: string }, ctx: Context) => {
      const app = await getOwnedApplication(ctx, id);
      limit(ctx, app.user_id);
      if (!ALLOWED[app.status].includes(status))
        throw err(`Cannot move an application from ${app.status} to ${status}.`, "BAD_USER_INPUT");
      // Only update if the status is still the one we checked, so two racing moves can't both win.
      const updated = await ctx.db.get<AppRow>(
        "UPDATE applications SET status = ? WHERE id = ? AND status = ? RETURNING *", [status, app.id, app.status]);
      if (!updated) throw err("This application changed in the meantime. Refresh and try again.", "BAD_USER_INPUT");
      ctx.pubsub.publish("applicationUpdated", app.user_id, updated);
      return updated;
    },
    withdrawApplication: async (_: unknown, { id }: { id: string }, ctx: Context) => {
      const app = await getOwnedApplication(ctx, id);
      limit(ctx, app.user_id);
      await ctx.db.run("DELETE FROM applications WHERE id = ?", [app.id]);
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
        ? ctx.db.all("SELECT * FROM applications WHERE user_id = ? AND status = ? ORDER BY applied_at DESC, id", [u.id, status])
        : ctx.db.all("SELECT * FROM applications WHERE user_id = ? ORDER BY applied_at DESC, id", [u.id]);
    },
  },

  Company: {
    hqCity: (c: { hq_city: string }) => c.hq_city,
    jobs: (c: { id: number }, args: { first: number; after?: string | null }, ctx: Context) =>
      pageJobs(ctx.db, ["company_id = ?"], [c.id], args.first, args.after),
  },

  Job: {
    remote: (j: JobRow) => j.remote,
    salaryMin: (j: JobRow) => j.salary_min,
    salaryMax: (j: JobRow) => j.salary_max,
    postedAt: (j: JobRow) => j.posted_at,
    company: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.company.load(j.company_id),
    skills: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.skills.load(j.id),
    applicationCount: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.applicationCount.load(j.id),
    myStatus: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.myStatus.load(j.id),
    matchScore: async (j: JobRow, _: unknown, ctx: Context) => {
      if (ctx.userId == null) return null;
      const mine = await ctx.loaders.userSkills.load(ctx.userId);
      const needed = await ctx.loaders.skills.load(j.id);
      if (!needed.length) return 0;
      return Math.round((needed.filter((s) => mine.has(s)).length / needed.length) * 100) / 100;
    },
  },

  Application: {
    appliedAt: (a: AppRow) => a.applied_at,
    job: (a: AppRow, _: unknown, ctx: Context) => ctx.db.get("SELECT * FROM jobs WHERE id = ?", [a.job_id]),
  },
};
