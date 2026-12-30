import { GraphQLError } from "graphql";
import { checkEligibility, eligibleSql, monthLabel, type Profile, type WorkAuthorization } from "./eligibility/check.js";
import { FRESH_SQL, freshness } from "./eligibility/freshness.js";
import { SPONSORS_SQL, h1bKey, type Family, type Sponsorship } from "./h1b.js";
import { extractRequirements, type Requirement, type Requirements } from "./eligibility/extract.js";
import { z } from "zod";
import * as he from "he";
import type { DB } from "./db.js";
import type { AppRow, Loaders } from "./loaders.js";
import { hashPassword, signToken, verifyPassword } from "./auth.js";
import type { GoogleVerifier } from "./google.js";
import { parseWithRules } from "./search/rules.js";
import type { JobFilter, Level } from "./search/vocab.js";
import type { PubSub } from "./pubsub.js";
import { RateLimiter } from "./limits.js";
import type { Fetch } from "./ingest/boards.js";
import { candidatePhrases, lookupCompany } from "./search/discover.js";
import { isTechRole } from "./ingest/normalize.js";
import { categoryOf, extractSkills, levelFromTitle } from "./ingest/normalize.js";
import { readResume, RESUME_MAX_BYTES } from "./resume.js";
import { findCompany } from "./search/companies.js";
import type { Matcher } from "./match/matcher.js";

type Sort = "NEWEST" | "RELEVANCE" | "BEST_MATCH";

export type SavedSearchRow = {
  id: number; user_id: number; query: string; eligible_only: boolean; created_at: string | Date; last_checked_at: string | Date;
};

export type Context = {
  db: DB;
  userId: number | null;
  loaders: Loaders;
  pubsub: PubSub;
  rateLimiter: RateLimiter;
  llmParser: ((query: string) => Promise<JobFilter>) | undefined;
  matcher: Matcher;
  ip: string;
  fetchFn: Fetch | undefined;
  /** Google sign-in: the app's client id (null when not set up) and the token checker. */
  google: { clientId: string | null; verify: GoogleVerifier | null };
};

// Company lookups call outside job feeds, so each caller gets a few per minute.
const lookupLimiter = new RateLimiter(6, 60_000);

/** Job columns for lists. The description and search vector are large, so they are loaded only when asked for. */
const JOB_COLS = `jobs.id, jobs.company_id, jobs.title, jobs.location, jobs.remote, jobs.salary_min, jobs.salary_max, jobs.posted_at,
  jobs.source, jobs.apply_url, jobs.department, jobs.level, jobs.category, jobs.employment_type, jobs.status, jobs.posted_by, jobs.requirements,
  jobs.last_seen_at, jobs.reopened`;

type JobRow = {
  id: number; company_id: number; title: string; location: string; remote: boolean; salary_min: number | null; salary_max: number | null;
  posted_at: string; source: string; apply_url: string | null; department: string; level: Level; employment_type: string;
  status: string; posted_by: number | null; rank?: number; requirements: Requirements | null; category: string;
  last_seen_at: string | Date | null; reopened: number;
};
export type UserRow = {
  id: number; name: string; email: string; password_hash: string | null; skills: string; role: "CANDIDATE" | "EMPLOYER";
  company_id: number | null; headline: string; location: string; resume_text: string | null; resume_filename: string | null;
  resume_updated_at: string | Date | null;
  work_authorization: WorkAuthorization | null; graduation: string | null; years_experience: number | null; has_clearance: boolean;
};
type NotificationRow = { id: number; user_id: number; kind: string; message: string; job_id: number | null; application_id: number | null; created_at: string | Date; read_at: string | Date | null };

export const MAX_PAGE_SIZE = 50;

/** Status changes allowed on an application. Final states cannot be reopened. */
const ALLOWED: Record<string, string[]> = {
  APPLIED: ["INTERVIEW", "REJECTED"],
  INTERVIEW: ["OFFER", "REJECTED"],
  OFFER: [],
  REJECTED: [],
};

const err = (message: string, code: string) => new GraphQLError(message, { extensions: { code } });

function limit(ctx: Context, key: string | number) {
  if (!ctx.rateLimiter.take(key)) throw err("Too many requests. Try again in a minute.", "RATE_LIMITED");
}

function requireUser(ctx: Context): number {
  if (ctx.userId == null) throw err("Sign in to do this.", "UNAUTHENTICATED");
  return ctx.userId;
}

// The signed-in user's row, read once per request however many resolvers ask for it.
const viewers = new WeakMap<Context, Promise<UserRow | undefined>>();
async function viewer(ctx: Context): Promise<UserRow> {
  const id = requireUser(ctx);
  if (!viewers.has(ctx)) viewers.set(ctx, ctx.db.get<UserRow>("SELECT * FROM users WHERE id = ?", [id]));
  const u = await viewers.get(ctx);
  if (!u) throw err("Sign in to do this.", "UNAUTHENTICATED");
  return u;
}

async function requireEmployer(ctx: Context): Promise<UserRow & { company_id: number }> {
  const u = await viewer(ctx);
  if (u.role !== "EMPLOYER" || u.company_id == null) throw err("Only employer accounts can do this.", "FORBIDDEN");
  return u as UserRow & { company_id: number };
}

const toId = (id: string | number) => {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647) throw err("Invalid id.", "BAD_USER_INPUT");
  return n;
};
const iso = (d: string | Date | null) => (d == null ? null : d instanceof Date ? d.toISOString() : new Date(d).toISOString());

// ---- Cursors -------------------------------------------------------------------------------------
// NEWEST pages by (posted_at, id), so new jobs never shift later pages. RELEVANCE pages by offset.

const b64 = (s: string) => Buffer.from(s).toString("base64url");
function decodeCursor(cursor: string): { kind: "n"; day: string; id: number } | { kind: "o"; offset: number } {
  const raw = Buffer.from(cursor, "base64url").toString();
  let m = raw.match(/^n:(\d{4}-\d{2}-\d{2}):(\d+)$/);
  if (m) return { kind: "n", day: m[1], id: Number(m[2]) };
  m = raw.match(/^o:(\d+)$/);
  if (m && Number(m[1]) <= 10_000) return { kind: "o", offset: Number(m[1]) };
  throw err("Invalid cursor.", "BAD_USER_INPUT");
}

// ---- Job listing ---------------------------------------------------------------------------------

const filterSchema = z
  .object({
    keywords: z.string().max(200).nullish(),
    titleContains: z.string().max(100).nullish(),
    location: z.string().max(100).nullish(),
    remote: z.boolean().nullish(),
    minSalary: z.number().int().min(0).nullish(),
    skill: z.string().max(50).nullish(),
    levels: z.array(z.enum(["INTERN", "ENTRY", "MID", "SENIOR", "MANAGER"])).max(5).nullish(),
    categories: z.array(z.enum(["ENGINEERING", "DATA_AI", "PRODUCT", "DESIGN", "SALES_MARKETING", "OPERATIONS", "OTHER"])).max(7).nullish(),
    company: z.string().max(100).nullish(),
    easyApplyOnly: z.boolean().nullish(),
    postedWithinDays: z.number().int().min(1).max(365).nullish(),
    eligibleOnly: z.boolean().nullish(),
    hideStale: z.boolean().nullish(),
    sponsorsH1b: z.boolean().nullish(),
  })
  .nullish();

// Words that mean the same thing in job titles: "Data Scientist" should also find "Data Science Intern".
const TITLE_SYNONYMS: Record<string, string> = {
  scientist: "(scientist:A | science:A)",
  engineer: "(engineer:A | engineering:A | developer:A)",
  ml: "(ml:A | (machine:A <-> learning:A))",
  ai: "(ai:A | (artificial:A <-> intelligence:A))",
  backend: "(backend:A | (back:A <-> end:A))",
};

/** Turns "Backend Engineer" into a title-only full-text query: (backend:A | back:A <-> end:A) & (engineer:A | ...). */
const titleQuery = (s: string) => {
  const words = s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.length ? words.map((w) => TITLE_SYNONYMS[w] ?? `${w}:A`).join(" & ") : null;
};

export type Where = { where: string[]; params: unknown[] };

function buildWhere(f: NonNullable<z.infer<typeof filterSchema>>, base: Where): Where {
  const { where, params } = { where: [...base.where], params: [...base.params] };
  if (f.keywords?.trim()) { where.push("jobs.search @@ websearch_to_tsquery('english', ?)"); params.push(f.keywords); }
  const tq = f.titleContains ? titleQuery(f.titleContains) : null;
  if (tq) { where.push("jobs.search @@ to_tsquery('english', ?)"); params.push(tq); }
  if (f.location) { where.push("jobs.location ILIKE ?"); params.push(`%${f.location.replace(/[%_\\]/g, "\\$&")}%`); }
  if (f.remote != null) { where.push("jobs.remote = ?"); params.push(f.remote); }
  if (f.minSalary != null) { where.push("jobs.salary_max >= ?"); params.push(f.minSalary); }
  if (f.skill) { where.push("EXISTS (SELECT 1 FROM job_skills s WHERE s.job_id = jobs.id AND s.skill = ?)"); params.push(f.skill); }
  if (f.levels?.length) { where.push("jobs.level = ANY(?::text[])"); params.push(f.levels); }
  if (f.categories?.length) { where.push("jobs.category = ANY(?::text[])"); params.push(f.categories); }
  if (f.company) { where.push("jobs.company_id = (SELECT id FROM companies WHERE slug = ?)"); params.push(f.company); }
  if (f.easyApplyOnly) where.push("jobs.source = 'employer'");
  if (f.hideStale) where.push(FRESH_SQL);
  if (f.sponsorsH1b) where.push(SPONSORS_SQL);
  if (f.postedWithinDays) { where.push("jobs.posted_at >= CURRENT_DATE - ?::int"); params.push(f.postedWithinDays); }
  return { where, params };
}

async function pageJobs(db: DB, w: Where, sort: Sort, keywords: string | null, first: number, after?: string | null, rank?: Map<number, number> | null) {
  if (first < 1 || first > MAX_PAGE_SIZE) throw err(`first must be between 1 and ${MAX_PAGE_SIZE}.`, "BAD_USER_INPUT");
  const whereSql = (extra: string[] = []) => {
    const all = [...w.where, ...extra];
    return all.length ? `WHERE ${all.join(" AND ")}` : "";
  };
  const totalCount = (await db.get<{ n: number }>(`SELECT COUNT(*)::int AS n FROM jobs ${whereSql()}`, w.params))!.n;
  const cursor = after ? decodeCursor(after) : null;
  let rows: JobRow[];
  let nextCursor: (r: JobRow, i: number) => string;
  if (sort === "BEST_MATCH" && rank) {
    // Rank every matching job by resume fit in memory, then load only the page.
    const offset = cursor?.kind === "o" ? cursor.offset : 0;
    const ids = (await db.all<{ id: number; posted_at: string }>(`SELECT jobs.id FROM jobs ${whereSql()}`, w.params)).map((r) => r.id);
    ids.sort((a, b) => (rank.get(b) ?? -Infinity) - (rank.get(a) ?? -Infinity) || b - a);
    const pageIds = ids.slice(offset, offset + first + 1);
    const byId = new Map((pageIds.length ? await db.all<JobRow>(`SELECT ${JOB_COLS} FROM jobs WHERE jobs.id = ANY(?::int[])`, [pageIds]) : []).map((r) => [r.id, r]));
    rows = pageIds.map((id) => byId.get(id)!).filter(Boolean);
    nextCursor = (_r, i) => b64(`o:${offset + i + 1}`);
  } else if (sort === "RELEVANCE" && keywords) {
    const offset = cursor?.kind === "o" ? cursor.offset : 0;
    rows = await db.all<JobRow>(
      `SELECT ${JOB_COLS}, ts_rank_cd(jobs.search, websearch_to_tsquery('english', ?)) AS rank FROM jobs ${whereSql()}
       ORDER BY rank DESC, jobs.posted_at DESC, jobs.id DESC LIMIT ? OFFSET ?`,
      [keywords, ...w.params, first + 1, offset],
    );
    nextCursor = (_r, i) => b64(`o:${offset + i + 1}`);
  } else {
    const extra: string[] = [];
    const params = [...w.params];
    if (cursor?.kind === "n") {
      extra.push("(jobs.posted_at, jobs.id) < (?::date, ?)");
      params.push(cursor.day, cursor.id);
    }
    rows = await db.all<JobRow>(
      `SELECT ${JOB_COLS} FROM jobs ${whereSql(extra)} ORDER BY jobs.posted_at DESC, jobs.id DESC LIMIT ?`,
      [...params, first + 1],
    );
    nextCursor = (r) => b64(`n:${r.posted_at}:${r.id}`);
  }
  const page = rows.slice(0, first);
  return {
    edges: page.map((node, i) => ({ cursor: nextCursor(node, i), node })),
    pageInfo: { endCursor: page.length ? nextCursor(page[page.length - 1], page.length - 1) : null, hasNextPage: rows.length > first },
    totalCount,
  };
}

const profileOf = (u: UserRow): Profile => ({
  workAuthorization: u.work_authorization, graduation: u.graduation, yearsExperience: u.years_experience, hasClearance: u.has_clearance,
});

async function listJobs(ctx: Context, rawFilter: unknown, sort: Sort | null | undefined, first: number, after?: string | null) {
  const parsed = filterSchema.safeParse(rawFilter);
  if (!parsed.success) throw err(parsed.error.issues[0].message, "BAD_USER_INPUT");
  const f = parsed.data ?? {};
  const w = buildWhere(f, { where: ["jobs.status = 'OPEN'"], params: [] });
  if (f.eligibleOnly) {
    const e = eligibleSql(profileOf(await viewer(ctx)));
    w.where.push(`(${e.sql})`);
    w.params.push(...e.params);
  }
  const keywords = f.keywords?.trim() || null;
  let rank: Map<number, number> | null = null;
  if (sort === "BEST_MATCH") {
    rank = ctx.userId == null ? null : (await ctx.matcher.scores(ctx.userId))?.byJob ?? null;
    if (!rank) throw err("Upload your resume to sort jobs by how well they match it.", "BAD_USER_INPUT");
  }
  return pageJobs(ctx.db, w, sort ?? (keywords ? "RELEVANCE" : "NEWEST"), keywords, first, after, rank);
}

/**
 * The SQL filter for a saved plain-English search, read with the free rules parser so it gives the same
 * answer every time the alerts run. With eligibleOnly, jobs whose rules rule the person out are left out.
 */
export async function searchWhere(db: DB, query: string, user: UserRow | null, eligibleOnly: boolean): Promise<Where> {
  const named = await findCompany(db, query);
  const text = named ? named.rest : query;
  const parsed: JobFilter = text ? parseWithRules(text) : {};
  if (named?.slug) parsed.company = named.slug;
  const w = buildWhere(parsed as NonNullable<z.infer<typeof filterSchema>>, { where: ["jobs.status = 'OPEN'"], params: [] });
  if (eligibleOnly && user) {
    const e = eligibleSql(profileOf(user));
    w.where.push(`(${e.sql})`);
    w.params.push(...e.params);
  }
  return w;
}

export const MAX_SAVED_SEARCHES = 10;

// ---- Applications and notifications ----------------------------------------------------------------

async function getApplication(ctx: Context, id: string | number): Promise<AppRow & { company_id: number; job_title: string; job_status: string }> {
  const app = await ctx.db.get<AppRow & { company_id: number; job_title: string; job_status: string }>(
    `SELECT a.*, j.company_id, j.title AS job_title, j.status AS job_status FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`,
    [toId(id)],
  );
  if (!app) throw err("Application not found.", "NOT_FOUND");
  return app;
}

async function notify(ctx: Context, db: DB, userId: number, kind: string, message: string, jobId: number | null, applicationId: number | null) {
  const n = await db.get<NotificationRow>(
    "INSERT INTO notifications (user_id, kind, message, job_id, application_id) VALUES (?, ?, ?, ?, ?) RETURNING *",
    [userId, kind, message, jobId, applicationId],
  );
  return () => ctx.pubsub.publish("notificationAdded", userId, n);
}

const STATUS_WORDS: Record<string, string> = { INTERVIEW: "moved you to the interview stage", OFFER: "made you an offer", REJECTED: "decided not to move forward" };

/** Short label for a rule, for chips on job cards. */
function requirementLabel(r: Requirement): string {
  switch (r.kind) {
    case "NO_SPONSORSHIP": return r.strength === "HARD" ? "No visa sponsorship" : "May not sponsor visas";
    case "SPONSORS": return "Sponsors visas";
    case "US_CITIZEN": return "US citizens only";
    case "US_PERSON": return "US citizen or green card";
    case "CLEARANCE": return r.active ? "Active clearance required" : "Security clearance";
    case "GRAD_WINDOW":
      return r.from && r.to ? (r.from.slice(0, 4) === r.to.slice(0, 4) && r.from.endsWith("-01") && r.to.endsWith("-12") ? `Graduating in ${r.from.slice(0, 4)}` : `Graduating ${monthLabel(r.from)} to ${monthLabel(r.to)}`)
        : r.from ? `Graduating ${monthLabel(r.from)} or later` : `Graduating by ${monthLabel(r.to!)}`;
    case "ENROLLED": return "Current students only";
    case "MIN_YEARS": return `${r.years}+ years of experience`;
  }
}

const FAMILY_WORDS: Record<string, string> = {
  ENGINEERING: "engineering", DATA_AI: "data and AI", PRODUCT: "product and program", DESIGN: "design",
  SALES_MARKETING: "sales and marketing", OPERATIONS: "operations and finance", OTHER: "other",
};
/** One plain sentence about a company's sponsorship record for this kind of role. */
function sponsorshipSummary(s: Sponsorship, similar: Family, category: string): string {
  const fy = `in FY${s.fiscalYear} (Oct ${s.fiscalYear - 1} to Sep ${s.fiscalYear})`;
  if (!s.filings) return `No H-1B filings found for this company ${fy}. It may file under another name, or not sponsor.`;
  const fam = FAMILY_WORDS[category] ?? "similar";
  if (!similar.filings) return `Filed ${s.filings.toLocaleString("en-US")} H-1B applications ${fy}, but none for ${fam} roles.`;
  const entry = similar.entryLevel ? `, ${similar.entryLevel.toLocaleString("en-US")} at the entry wage level` : ", none at the entry wage level";
  return `Filed ${similar.filings.toLocaleString("en-US")} H-1B applications for ${fam} roles ${fy}${entry}.`;
}

// ---- Input validation ------------------------------------------------------------------------------

const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(200);
const signUpSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(100),
  email,
  password: z.string().min(8, "Use at least 8 characters for your password.").max(200),
  role: z.enum(["CANDIDATE", "EMPLOYER"]),
  companyName: z.string().trim().max(100).nullish(),
});
const profileSchema = z.object({
  name: z.string().trim().min(1).max(100).nullish(),
  headline: z.string().trim().max(200).nullish(),
  location: z.string().trim().max(100).nullish(),
  skills: z.array(z.string().trim().min(1).max(40)).max(40).nullish(),
  workAuthorization: z.enum(["US_CITIZEN", "PERMANENT_RESIDENT", "AUTHORIZED", "STUDENT_VISA", "NEEDS_SPONSORSHIP"]).nullish(),
  graduation: z.string().regex(/^(19|20)\d\d-(0[1-9]|1[0-2])$/, "Use YYYY-MM for the graduation month.").nullish(),
  yearsExperience: z.number().int().min(0).max(60).nullish(),
  hasClearance: z.boolean().nullish(),
});
const jobSchema = z
  .object({
    title: z.string().trim().min(3, "Enter a job title.").max(150),
    location: z.string().trim().min(2, "Enter a location.").max(150),
    remote: z.boolean(),
    level: z.enum(["INTERN", "ENTRY", "MID", "SENIOR", "MANAGER"]),
    employmentType: z.string().trim().max(50).default("Full-time"),
    department: z.string().trim().max(100).default(""),
    salaryMin: z.number().int().min(0).max(2_000_000).nullish(),
    salaryMax: z.number().int().min(0).max(2_000_000).nullish(),
    description: z.string().trim().min(50, "Write at least a few sentences about the role.").max(20_000),
  })
  .refine((j) => j.salaryMin == null || j.salaryMax == null || j.salaryMin <= j.salaryMax, "The minimum salary can't be above the maximum.");

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw err(r.error.issues[0].message, "BAD_USER_INPUT");
  return r.data;
}

/** Plain text to safe HTML: paragraphs, and "- " lines as bullet lists. */
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      const isBullet = (l: string) => /^[-*•]\s+/.test(l);
      let html = "";
      let para: string[] = [];
      let list: string[] = [];
      const flush = () => {
        if (para.length) html += `<p>${para.map((l) => he.escape(l)).join("<br>")}</p>`;
        if (list.length) html += `<ul>${list.map((l) => `<li>${he.escape(l.replace(/^[-*•]\s+/, ""))}</li>`).join("")}</ul>`;
        para = [];
        list = [];
      };
      for (const l of lines) {
        if (isBullet(l)) { if (para.length) { const p = para; para = []; html += `<p>${p.map((x) => he.escape(x)).join("<br>")}</p>`; } list.push(l); }
        else { if (list.length) flush(); para.push(l); }
      }
      flush();
      return html;
    })
    .join("");
}

function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "company";
}

// ---- Resolvers ---------------------------------------------------------------------------------------

export const resolvers = {
  AuthPayload: { newAccount: (p: { newAccount?: boolean }) => !!p.newAccount },
  Query: {
    me: async (_: unknown, __: unknown, ctx: Context) =>
      ctx.userId == null ? null : ((await ctx.db.get("SELECT * FROM users WHERE id = ?", [ctx.userId])) ?? null),
    job: async (_: unknown, { id }: { id: string }, ctx: Context) =>
      (await ctx.db.get(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [toId(id)])) ?? null,
    jobs: (_: unknown, args: { filter?: unknown; sort?: Sort; first: number; after?: string | null }, ctx: Context) =>
      listJobs(ctx, args.filter, args.sort, args.first, args.after),
    searchJobs: async (
      _: unknown,
      args: { query: string; filter?: JobFilter | null; sort?: Sort | null; first: number; after?: string | null },
      ctx: Context,
    ) => {
      const query = args.query.trim();
      if (query.length > 300) throw err("Search must be 300 characters or fewer.", "BAD_USER_INPUT");
      let parser = "rules";
      let parsed: JobFilter = {};
      // A company name in the search ("doordash data engineer") goes straight to that company.
      const named = args.filter?.company ? null : await findCompany(ctx.db, query);
      const text = named ? named.rest : query;
      if (text) {
        if (ctx.llmParser) {
          try {
            parsed = await ctx.llmParser(text);
            parser = "llm";
          } catch {
            parsed = parseWithRules(text);
            parser = "rules-fallback";
          }
        } else parsed = parseWithRules(text);
      }
      if (named?.slug) parsed.company = named.slug;
      // Filters the user picked in the UI win over what the sentence said.
      const explicit = Object.fromEntries(Object.entries(args.filter ?? {}).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));
      const filter = { ...parsed, ...explicit };
      // A company with no public feed (Google, Amazon...): its jobs are not here, so say where they are.
      if (named?.elsewhere && !Object.keys(parsed).length) parsed.keywords = named.rest || null;
      return {
        parser, filter: parsed, elsewhere: named?.elsewhere ?? null,
        // No company recognized, but the search starts with words that could be one: the app can look it up.
        lookupName: named ? null : candidatePhrases(query)[0] ?? null,
        jobs: await listJobs(ctx, filter, args.sort, args.first, args.after),
      };
    },
    companies: (_: unknown, __: unknown, ctx: Context) =>
      ctx.db.all(
        `SELECT c.id, c.name, c.slug, c.website, c.about, c.source FROM companies c
         ORDER BY (SELECT COUNT(*) FROM jobs j WHERE j.company_id = c.id AND j.status = 'OPEN') DESC, c.name LIMIT 100`,
      ),
    company: async (_: unknown, { slug }: { slug: string }, ctx: Context) =>
      (await ctx.db.get("SELECT id, name, slug, website, about, source FROM companies WHERE slug = ?", [slug])) ?? null,
    pipeline: async (_: unknown, __: unknown, ctx: Context) => {
      const userId = requireUser(ctx);
      const rows = await ctx.db.all<{ status: string; n: number }>(
        "SELECT status, COUNT(*)::int AS n FROM applications WHERE user_id = ? GROUP BY status", [userId]);
      const by = new Map(rows.map((r) => [r.status, r.n]));
      return Object.keys(ALLOWED).map((status) => ({ status, count: by.get(status) ?? 0 }));
    },
    notifications: (_: unknown, { first }: { first: number }, ctx: Context) => {
      const userId = requireUser(ctx);
      if (first < 1 || first > MAX_PAGE_SIZE) throw err(`first must be between 1 and ${MAX_PAGE_SIZE}.`, "BAD_USER_INPUT");
      return ctx.db.all("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", [userId, first]);
    },
    authConfig: (_: unknown, __: unknown, ctx: Context) => ({ googleClientId: ctx.google.clientId }),
    stats: async (_: unknown, __: unknown, ctx: Context) => {
      const r = await ctx.db.get<{ open_jobs: number; companies: number; last: string | Date | null; matchable: number }>(
        `SELECT (SELECT COUNT(*)::int FROM jobs WHERE status = 'OPEN') AS open_jobs,
                (SELECT COUNT(DISTINCT company_id)::int FROM jobs WHERE status = 'OPEN') AS companies,
                (SELECT MAX(finished_at) FROM import_runs) AS last,
                (SELECT COUNT(*)::int FROM jobs WHERE status = 'OPEN' AND embedding_v IS NOT NULL) AS matchable`,
      );
      return { openJobs: r!.open_jobs, companies: r!.companies, lastImportAt: iso(r!.last), matchableJobs: r!.matchable };
    },
    myJobs: async (_: unknown, __: unknown, ctx: Context) => {
      const me = await requireEmployer(ctx);
      return ctx.db.all(`SELECT ${JOB_COLS} FROM jobs WHERE company_id = ? ORDER BY status DESC, posted_at DESC, id DESC`, [me.company_id]);
    },
    applicants: async (_: unknown, { jobId, status }: { jobId: string; status?: string }, ctx: Context) => {
      const me = await requireEmployer(ctx);
      const job = await ctx.db.get<{ company_id: number }>("SELECT company_id FROM jobs WHERE id = ?", [toId(jobId)]);
      if (!job) throw err("Job not found.", "NOT_FOUND");
      if (job.company_id !== me.company_id) throw err("You can only see applicants to your own company's jobs.", "FORBIDDEN");
      return status
        ? ctx.db.all("SELECT * FROM applications WHERE job_id = ? AND status = ? ORDER BY applied_at DESC, id DESC", [toId(jobId), status])
        : ctx.db.all("SELECT * FROM applications WHERE job_id = ? ORDER BY applied_at DESC, id DESC", [toId(jobId)]);
    },
  },

  Mutation: {
    lookupCompany: async (_: unknown, { query }: { query: string }, ctx: Context) => {
      if (query.length > 300) throw err("Search must be 300 characters or fewer.", "BAD_USER_INPUT");
      if (!lookupLimiter.take(ctx.userId ?? ctx.ip ?? "anon")) throw err("Too many company lookups. Try again in a minute.", "RATE_LIMITED");
      let r;
      try {
        r = await lookupCompany(ctx.db, query, { fetchFn: ctx.fetchFn, keep: isTechRole });
      } catch (e) {
        throw err(e instanceof Error && e.message.startsWith("Too many") ? e.message : "Couldn't reach the job feeds. Try again.", "RATE_LIMITED");
      }
      const company = r.slug ? await ctx.db.get("SELECT id, name, slug, website, about, source FROM companies WHERE slug = ?", [r.slug]) : null;
      return { status: r.status, company, jobs: r.jobs };
    },
    signUp: async (_: unknown, { input }: { input: unknown }, ctx: Context) => {
      const i = parse(signUpSchema, input);
      limit(ctx, `signup:${i.email}`);
      return ctx.db.tx(async (t) => {
        if (await t.get("SELECT 1 FROM users WHERE email = ?", [i.email]))
          throw err("An account with this email already exists. Sign in instead.", "BAD_USER_INPUT");
        let companyId: number | null = null;
        if (i.role === "EMPLOYER") {
          if (!i.companyName) throw err("Enter the company you hire for.", "BAD_USER_INPUT");
          const clash = await t.get("SELECT 1 FROM companies WHERE lower(name) = lower(?) AND source <> 'employer'", [i.companyName]);
          if (clash) throw err("That company's jobs are imported from its own careers site, so it can't be claimed here.", "BAD_USER_INPUT");
          const existing = await t.get<{ id: number }>("SELECT id FROM companies WHERE lower(name) = lower(?) AND source = 'employer'", [i.companyName]);
          if (existing) companyId = existing.id;
          else {
            let slug = slugify(i.companyName);
            if (await t.get("SELECT 1 FROM companies WHERE slug = ?", [slug])) slug = `${slug}-${Date.now().toString(36)}`;
            companyId = (await t.get<{ id: number }>(
              "INSERT INTO companies (name, slug, source, h1b_keys) VALUES (?, ?, 'employer', ?) RETURNING id", [i.companyName, slug, [h1bKey(i.companyName!)]]))!.id;
          }
        }
        const user = (await t.get<UserRow>(
          "INSERT INTO users (name, email, password_hash, role, company_id) VALUES (?, ?, ?, ?, ?) RETURNING *",
          [i.name, i.email, hashPassword(i.password), i.role, companyId],
        ))!;
        return { token: signToken(user.id), user };
      });
    },
    login: async (_: unknown, { email: rawEmail, password }: { email: string; password: string }, ctx: Context) => {
      const e = rawEmail.trim().toLowerCase();
      limit(ctx, `login:${e}`);
      const user = await ctx.db.get<UserRow>("SELECT * FROM users WHERE email = ?", [e]);
      if (user && !user.password_hash) throw err("This account signs in with Google. Press Continue with Google.", "UNAUTHENTICATED");
      if (!user || !verifyPassword(password, user.password_hash!)) throw err("Wrong email or password.", "UNAUTHENTICATED");
      return { token: signToken(user.id), user };
    },
    googleSignIn: async (_: unknown, { credential }: { credential: string }, ctx: Context) => {
      const verify = ctx.google.verify;
      if (!verify) throw err("Google sign-in isn't set up on this server yet.", "BAD_USER_INPUT");
      limit(ctx, `google:${ctx.ip}`);
      let id;
      try {
        id = await verify(credential);
      } catch {
        throw err("Google sign-in didn't go through. Please try again.", "UNAUTHENTICATED");
      }
      return ctx.db.tx(async (t) => {
        // Same Google account as before, then an existing account with that (Google-verified) email, then a new job seeker.
        let user = await t.get<UserRow>("SELECT * FROM users WHERE google_sub = ?", [id.sub]);
        if (user) return { token: signToken(user.id), user, newAccount: false };
        user = await t.get<UserRow>("UPDATE users SET google_sub = ? WHERE email = ? AND google_sub IS NULL RETURNING *", [id.sub, id.email]);
        if (user) return { token: signToken(user.id), user, newAccount: false };
        if (await t.get("SELECT 1 FROM users WHERE email = ?", [id.email]))
          throw err("This email is linked to a different Google account.", "BAD_USER_INPUT");
        user = (await t.get<UserRow>(
          "INSERT INTO users (name, email, password_hash, role, google_sub) VALUES (?, ?, NULL, 'CANDIDATE', ?) RETURNING *",
          [id.name, id.email, id.sub],
        ))!;
        return { token: signToken(user.id), user, newAccount: true };
      });
    },
    updateProfile: async (_: unknown, { input }: { input: unknown }, ctx: Context) => {
      const userId = requireUser(ctx);
      const i = parse(profileSchema, input);
      return ctx.db.get(
        `UPDATE users SET name = COALESCE(?, name), headline = COALESCE(?, headline), location = COALESCE(?, location),
           skills = COALESCE(?, skills), has_clearance = COALESCE(?, has_clearance),
           work_authorization = CASE WHEN ? THEN ? ELSE work_authorization END,
           graduation = CASE WHEN ? THEN ? ELSE graduation END,
           years_experience = CASE WHEN ? THEN ?::smallint ELSE years_experience END
         WHERE id = ? RETURNING *`,
        // An explicit null clears a field; leaving it out keeps it.
        [i.name ?? null, i.headline ?? null, i.location ?? null, i.skills ? [...new Set(i.skills)].join(",") : null, i.hasClearance ?? null,
          i.workAuthorization !== undefined, i.workAuthorization ?? null, i.graduation !== undefined, i.graduation ?? null,
          i.yearsExperience !== undefined, i.yearsExperience ?? null, userId],
      );
    },
    uploadResume: async (_: unknown, { file }: { file: File }, ctx: Context) => {
      const userId = requireUser(ctx);
      limit(ctx, userId);
      if (file.size > RESUME_MAX_BYTES) throw err("Resumes can be up to 2 MB.", "BAD_USER_INPUT");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = await readResume(bytes, file.name).catch((e: Error) => { throw err(e.message, "BAD_USER_INPUT"); });
      // Matching data. If the model fails, the upload still works and matching retries on first use.
      const m = await ctx.matcher.embedResume(text).catch((e) => { console.error("Resume embedding failed:", e); return null; });
      ctx.matcher.forget(userId);
      return ctx.db.get(
        `UPDATE users SET resume_file = ?, resume_filename = ?, resume_text = ?, resume_updated_at = now(),
           resume_chunks = ?::jsonb, resume_vectors = ? WHERE id = ? RETURNING *`,
        [Buffer.from(bytes), file.name.slice(0, 200), text, m ? JSON.stringify(m.chunks) : null, m?.vectors ?? null, userId],
      );
    },
    deleteResume: (_: unknown, __: unknown, ctx: Context) =>
      ctx.db.get(
        "UPDATE users SET resume_file = NULL, resume_filename = NULL, resume_text = NULL, resume_updated_at = NULL, resume_chunks = NULL, resume_vectors = NULL WHERE id = ? RETURNING *",
        [requireUser(ctx)],
      ),
    saveJob: async (_: unknown, { jobId }: { jobId: string }, ctx: Context) => {
      const userId = requireUser(ctx);
      const job = await ctx.db.get(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [toId(jobId)]);
      if (!job) throw err("Job not found.", "NOT_FOUND");
      await ctx.db.run("INSERT INTO saved_jobs (user_id, job_id) VALUES (?, ?) ON CONFLICT DO NOTHING", [userId, toId(jobId)]);
      ctx.loaders.saved.clear(toId(jobId));
      return job;
    },
    unsaveJob: async (_: unknown, { jobId }: { jobId: string }, ctx: Context) => {
      const userId = requireUser(ctx);
      const job = await ctx.db.get(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [toId(jobId)]);
      if (!job) throw err("Job not found.", "NOT_FOUND");
      await ctx.db.run("DELETE FROM saved_jobs WHERE user_id = ? AND job_id = ?", [userId, toId(jobId)]);
      ctx.loaders.saved.clear(toId(jobId));
      return job;
    },
    applyToJob: async (_: unknown, { jobId, notes }: { jobId: string; notes?: string | null }, ctx: Context) => {
      const me = await viewer(ctx);
      limit(ctx, me.id);
      if (me.role !== "CANDIDATE") throw err("Switch to a job seeker account to apply.", "FORBIDDEN");
      if (notes && notes.length > 2000) throw err("Your note must be 2,000 characters or fewer.", "BAD_USER_INPUT");
      const job = await ctx.db.get<JobRow>(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [toId(jobId)]);
      if (!job) throw err("Job not found.", "NOT_FOUND");
      if (job.status !== "OPEN") throw err("This job is no longer accepting applications.", "BAD_USER_INPUT");
      if (job.source !== "employer") throw err("Apply for this job on the company's site, then track it here.", "BAD_USER_INPUT");
      if (!me.resume_filename) throw err("Upload your resume before you apply.", "BAD_USER_INPUT");
      const after: (() => void)[] = [];
      const created = await ctx.db.tx(async (t) => {
        // The UNIQUE (user_id, job_id) constraint decides duplicates, so two clicks at once can't both apply.
        const app = await t.get<AppRow>(
          `INSERT INTO applications (user_id, job_id, status, kind, notes, applied_at) VALUES (?, ?, 'APPLIED', 'EASY_APPLY', ?, CURRENT_DATE)
           ON CONFLICT (user_id, job_id) DO NOTHING RETURNING *`,
          [me.id, job.id, notes ?? ""],
        );
        if (!app) throw err("You already applied to this job.", "BAD_USER_INPUT");
        const employers = await t.all<{ id: number }>("SELECT id FROM users WHERE company_id = ? AND role = 'EMPLOYER'", [job.company_id]);
        for (const e of employers) after.push(await notify(ctx, t, e.id, "NEW_APPLICANT", `${me.name} applied to ${job.title}.`, job.id, app.id));
        return app;
      });
      after.forEach((f) => f());
      ctx.pubsub.publish("applicationUpdated", me.id, created);
      return created;
    },
    trackApplication: async (_: unknown, { jobId, notes }: { jobId: string; notes?: string | null }, ctx: Context) => {
      const me = await viewer(ctx);
      limit(ctx, me.id);
      if (notes && notes.length > 2000) throw err("Your note must be 2,000 characters or fewer.", "BAD_USER_INPUT");
      const job = await ctx.db.get<JobRow>(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [toId(jobId)]);
      if (!job) throw err("Job not found.", "NOT_FOUND");
      if (job.source === "employer") throw err("This job takes applications on JobGraph. Use Easy Apply instead.", "BAD_USER_INPUT");
      const created = await ctx.db.get<AppRow>(
        `INSERT INTO applications (user_id, job_id, status, kind, notes, applied_at) VALUES (?, ?, 'APPLIED', 'TRACKED', ?, CURRENT_DATE)
         ON CONFLICT (user_id, job_id) DO NOTHING RETURNING *`,
        [me.id, job.id, notes ?? ""],
      );
      if (!created) throw err("You're already tracking this job.", "BAD_USER_INPUT");
      ctx.pubsub.publish("applicationUpdated", me.id, created);
      return created;
    },
    updateApplicationStatus: async (_: unknown, { id, status }: { id: string; status: string }, ctx: Context) => {
      const me = await viewer(ctx);
      const app = await getApplication(ctx, id);
      // Tracked applications belong to the candidate. Easy Apply decisions belong to the hiring company.
      if (app.kind === "TRACKED" && app.user_id !== me.id) throw err("You can only change your own applications.", "FORBIDDEN");
      if (app.kind === "EASY_APPLY" && !(me.role === "EMPLOYER" && me.company_id === app.company_id))
        throw err(app.user_id === me.id ? "The employer updates this application. You can withdraw it." : "You can only change your own applications.", "FORBIDDEN");
      limit(ctx, me.id);
      if (!ALLOWED[app.status].includes(status))
        throw err(`Cannot move an application from ${app.status} to ${status}.`, "BAD_USER_INPUT");
      const after: (() => void)[] = [];
      const updated = await ctx.db.tx(async (t) => {
        // Only update if the status is still the one we checked, so two racing moves can't both win.
        const row = await t.get<AppRow>(
          "UPDATE applications SET status = ?, updated_at = now() WHERE id = ? AND status = ? RETURNING *", [status, app.id, app.status]);
        if (!row) throw err("This application changed in the meantime. Refresh and try again.", "BAD_USER_INPUT");
        if (app.kind === "EASY_APPLY") {
          const company = (await t.get<{ name: string }>("SELECT name FROM companies WHERE id = ?", [app.company_id]))!;
          after.push(await notify(ctx, t, app.user_id, "STATUS_CHANGED", `${company.name} ${STATUS_WORDS[status]} for ${app.job_title}.`, app.job_id, app.id));
        }
        return row;
      });
      after.forEach((f) => f());
      ctx.pubsub.publish("applicationUpdated", app.user_id, updated);
      return updated;
    },
    withdrawApplication: async (_: unknown, { id }: { id: string }, ctx: Context) => {
      const userId = requireUser(ctx);
      const app = await getApplication(ctx, id);
      if (app.user_id !== userId) throw err("You can only change your own applications.", "FORBIDDEN");
      limit(ctx, userId);
      await ctx.db.run("DELETE FROM applications WHERE id = ?", [app.id]);
      return true;
    },
    postJob: async (_: unknown, { input }: { input: unknown }, ctx: Context) => {
      const me = await requireEmployer(ctx);
      limit(ctx, me.id);
      const j = parse(jobSchema, input);
      const html = textToHtml(j.description);
      return ctx.db.tx(async (t) => {
        const job = (await t.get<JobRow>(
          `INSERT INTO jobs (company_id, company_name, title, location, remote, level, employment_type, department, salary_min, salary_max,
             posted_at, source, description_html, description_text, posted_by, category, requirements)
           VALUES (?, (SELECT name FROM companies WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_DATE, 'employer', ?, ?, ?, ?, ?::jsonb) RETURNING ${JOB_COLS.replace(/jobs\./g, "")}`,
          [me.company_id, me.company_id, j.title, j.location, j.remote, j.level ?? levelFromTitle(j.title), j.employmentType, j.department,
            j.salaryMin ?? null, j.salaryMax ?? null, html, j.description, me.id, categoryOf(j.title, j.department), JSON.stringify(extractRequirements(j.description, j.title))],
        ))!;
        const skills = extractSkills(j.title, j.description);
        if (skills.length)
          await t.run(`INSERT INTO job_skills (job_id, skill) VALUES ${skills.map(() => "(?, ?)").join(", ")}`, skills.flatMap((s) => [job.id, s]));
        return job;
      });
    },
    closeJob: async (_: unknown, { id }: { id: string }, ctx: Context) => {
      const me = await requireEmployer(ctx);
      const job = await ctx.db.get<JobRow>(
        `UPDATE jobs SET status = 'CLOSED', updated_at = now() WHERE id = ? AND company_id = ? AND source = 'employer' RETURNING ${JOB_COLS.replace(/jobs\./g, "")}`,
        [toId(id), me.company_id],
      );
      if (!job) throw err("Job not found among your company's jobs.", "NOT_FOUND");
      return job;
    },
    saveSearch: async (_: unknown, { query, eligibleOnly }: { query: string; eligibleOnly?: boolean | null }, ctx: Context) => {
      const userId = requireUser(ctx);
      limit(ctx, userId);
      const q = query.trim().replace(/\s+/g, " ");
      if (q.length < 2 || q.length > 200) throw err("A saved search must be 2 to 200 characters.", "BAD_USER_INPUT");
      const eligible = eligibleOnly ?? false;
      const existing = await ctx.db.get<SavedSearchRow>(
        "SELECT * FROM saved_searches WHERE user_id = ? AND lower(query) = lower(?) AND eligible_only = ?", [userId, q, eligible]);
      if (existing) return existing;
      const { n } = (await ctx.db.get<{ n: number }>("SELECT COUNT(*)::int AS n FROM saved_searches WHERE user_id = ?", [userId]))!;
      if (n >= MAX_SAVED_SEARCHES) throw err(`You can save up to ${MAX_SAVED_SEARCHES} searches. Delete one first.`, "BAD_USER_INPUT");
      return ctx.db.get<SavedSearchRow>(
        "INSERT INTO saved_searches (user_id, query, eligible_only) VALUES (?, ?, ?) RETURNING *", [userId, q, eligible]);
    },
    deleteSavedSearch: async (_: unknown, { id }: { id: string }, ctx: Context) =>
      (await ctx.db.run("DELETE FROM saved_searches WHERE id = ? AND user_id = ?", [toId(id), requireUser(ctx)])) > 0,
    markNotificationsRead: (_: unknown, __: unknown, ctx: Context) =>
      ctx.db.run("UPDATE notifications SET read_at = now() WHERE user_id = ? AND read_at IS NULL", [requireUser(ctx)]),
  },

  Subscription: {
    applicationUpdated: {
      // Each user listens on their own topic, so nobody receives another user's updates.
      subscribe: (_: unknown, __: unknown, ctx: Context) => ctx.pubsub.subscribe("applicationUpdated", requireUser(ctx)),
      resolve: (payload: AppRow) => payload,
    },
    notificationAdded: {
      subscribe: (_: unknown, __: unknown, ctx: Context) => ctx.pubsub.subscribe("notificationAdded", requireUser(ctx)),
      resolve: (payload: NotificationRow) => payload,
    },
  },

  SavedSearch: {
    eligibleOnly: (r: SavedSearchRow) => r.eligible_only,
    createdAt: (r: SavedSearchRow) => iso(r.created_at),
    lastCheckedAt: (r: SavedSearchRow) => iso(r.last_checked_at),
    matches: async (r: SavedSearchRow, _: unknown, ctx: Context) => {
      const w = await searchWhere(ctx.db, r.query, r.eligible_only ? await viewer(ctx) : null, r.eligible_only);
      return (await ctx.db.get<{ n: number }>(`SELECT COUNT(*)::int AS n FROM jobs WHERE ${w.where.join(" AND ")}`, w.params))!.n;
    },
    newThisWeek: async (r: SavedSearchRow, _: unknown, ctx: Context) => {
      const w = await searchWhere(ctx.db, r.query, r.eligible_only ? await viewer(ctx) : null, r.eligible_only);
      return (await ctx.db.get<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM jobs WHERE ${[...w.where, "jobs.first_seen_at >= now() - interval '7 days'"].join(" AND ")}`, w.params))!.n;
    },
  },

  User: {
    email: (u: UserRow, _: unknown, ctx: Context) => {
      if (ctx.userId !== u.id) throw err("You can only see your own email.", "FORBIDDEN");
      return u.email;
    },
    skills: (u: UserRow) => (u.skills ? u.skills.split(",") : []),
    company: (u: UserRow, _: unknown, ctx: Context) => (u.company_id ? ctx.loaders.company.load(u.company_id) : null),
    resume: (u: UserRow) =>
      u.resume_filename
        ? { filename: u.resume_filename, updatedAt: iso(u.resume_updated_at), skills: extractSkills("", u.resume_text ?? ""), downloadPath: `/files/resume/${u.id}` }
        : null,
    applications: (u: UserRow, { status }: { status?: string }, ctx: Context) => {
      if (ctx.userId !== u.id) throw err("You can only see your own applications.", "FORBIDDEN");
      return status
        ? ctx.db.all("SELECT * FROM applications WHERE user_id = ? AND status = ? ORDER BY updated_at DESC, id DESC", [u.id, status])
        : ctx.db.all("SELECT * FROM applications WHERE user_id = ? ORDER BY updated_at DESC, id DESC", [u.id]);
    },
    savedSearches: (u: UserRow, _: unknown, ctx: Context) => {
      if (ctx.userId !== u.id) throw err("You can only see your own saved searches.", "FORBIDDEN");
      return ctx.db.all("SELECT * FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC, id DESC", [u.id]);
    },
    savedJobs: (u: UserRow, _: unknown, ctx: Context) => {
      if (ctx.userId !== u.id) throw err("You can only see your own saved jobs.", "FORBIDDEN");
      return ctx.db.all(
        `SELECT ${JOB_COLS} FROM saved_jobs s JOIN jobs ON jobs.id = s.job_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 200`, [u.id]);
    },
    workAuthorization: (u: UserRow, _: unknown, ctx: Context) => (ctx.userId === u.id ? u.work_authorization : null),
    graduation: (u: UserRow, _: unknown, ctx: Context) => (ctx.userId === u.id ? u.graduation : null),
    yearsExperience: (u: UserRow, _: unknown, ctx: Context) => (ctx.userId === u.id ? u.years_experience : null),
    hasClearance: (u: UserRow, _: unknown, ctx: Context) => ctx.userId === u.id && u.has_clearance,
    unreadNotifications: async (u: UserRow, _: unknown, ctx: Context) =>
      ctx.userId !== u.id ? 0 : (await ctx.db.get<{ n: number }>("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", [u.id]))!.n,
  },

  ParsedFilter: {
    company: (f: JobFilter, _: unknown, ctx: Context) => (f.company ? ctx.db.get("SELECT * FROM companies WHERE slug = ?", [f.company]) : null),
  },
  Company: {
    sponsorship: (c: { id: number }, _: unknown, ctx: Context) => ctx.loaders.sponsorship.load(c.id),
    openJobs: (c: { id: number }, _: unknown, ctx: Context) => ctx.loaders.openJobs.load(c.id),
    jobs: (c: { id: number }, args: { first: number; after?: string | null }, ctx: Context) =>
      pageJobs(ctx.db, { where: ["jobs.status = 'OPEN'", "jobs.company_id = ?"], params: [c.id] }, "NEWEST", null, args.first, args.after),
  },

  Job: {
    salaryMin: (j: JobRow) => j.salary_min,
    salaryMax: (j: JobRow) => j.salary_max,
    postedAt: (j: JobRow) => j.posted_at,
    department: (j: JobRow) => j.department,
    employmentType: (j: JobRow) => j.employment_type,
    easyApply: (j: JobRow) => j.source === "employer",
    applyUrl: (j: JobRow) => j.apply_url,
    company: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.company.load(j.company_id),
    skills: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.skills.load(j.id),
    description: async (j: JobRow, _: unknown, ctx: Context) => (await ctx.loaders.description.load(j.id)).html,
    snippet: async (j: JobRow, _: unknown, ctx: Context) => {
      const text = (await ctx.loaders.description.load(j.id)).text.replace(/\s+/g, " ").trim();
      return text.length > 220 ? `${text.slice(0, 217).replace(/\s\S*$/, "")}...` : text;
    },
    applicationCount: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.applicationCount.load(j.id),
    saved: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.saved.load(j.id),
    myApplication: (j: JobRow, _: unknown, ctx: Context) => ctx.loaders.myApplication.load(j.id),
    matchScore: async (j: JobRow, _: unknown, ctx: Context) => {
      if (ctx.userId == null) return null;
      const [mine, needed] = await Promise.all([ctx.loaders.userSkills.load(ctx.userId), ctx.loaders.skills.load(j.id)]);
      if (!needed.length) return null;
      return Math.round((needed.filter((s) => mine.has(s)).length / needed.length) * 100) / 100;
    },
    fit: async (j: JobRow, _: unknown, ctx: Context) => {
      if (ctx.userId == null) return null;
      if ((await viewer(ctx)).role !== "CANDIDATE") return null;
      return ctx.matcher.fitFor(ctx.userId, j.id);
    },
    missingSkills: async (j: JobRow, _: unknown, ctx: Context) => {
      if (ctx.userId == null) return [];
      const [mine, needed] = await Promise.all([ctx.loaders.userSkills.load(ctx.userId), ctx.loaders.skills.load(j.id)]);
      return needed.filter((s) => !mine.has(s));
    },
    sponsorship: async (j: JobRow, _: unknown, ctx: Context) => {
      const s = await ctx.loaders.sponsorship.load(j.company_id);
      const similar = s.families.find((f) => f.category === j.category) ?? { category: j.category, filings: 0, entryLevel: 0, medianWage: null };
      return { ...s, similar, summary: sponsorshipSummary(s, similar, j.category) };
    },
    freshness: async (j: JobRow, _: unknown, ctx: Context) =>
      freshness(j, j.requirements?.evergreen ?? null, j.source === "employer" ? 0 : await ctx.loaders.reposts.load(j.id)),
    requirements: (j: JobRow) => (j.requirements?.items ?? []).map((r) => ({ kind: r.kind, label: requirementLabel(r), quote: r.quote })),
    eligibility: async (j: JobRow, _: unknown, ctx: Context) => {
      if (ctx.userId == null) return null;
      const me = await viewer(ctx);
      if (me.role !== "CANDIDATE") return null;
      return checkEligibility(j.requirements, profileOf(me));
    },
  },

  Application: {
    appliedAt: (a: AppRow) => a.applied_at,
    updatedAt: (a: AppRow) => iso(a.updated_at),
    job: (a: AppRow, _: unknown, ctx: Context) => ctx.db.get(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [a.job_id]),
    candidate: async (a: AppRow, _: unknown, ctx: Context) => {
      const me = await viewer(ctx);
      if (me.id !== a.user_id) {
        const job = await ctx.db.get<{ company_id: number }>("SELECT company_id FROM jobs WHERE id = ?", [a.job_id]);
        if (!(me.role === "EMPLOYER" && me.company_id === job?.company_id && a.kind === "EASY_APPLY"))
          throw err("Only the hiring company can see this candidate.", "FORBIDDEN");
      }
      return ctx.db.get("SELECT * FROM users WHERE id = ?", [a.user_id]);
    },
  },

  Candidate: {
    skills: (u: UserRow) => [...new Set([...(u.skills ? u.skills.split(",") : []), ...extractSkills("", u.resume_text ?? "")])],
    hasResume: (u: UserRow) => !!u.resume_filename,
    resumeText: (u: UserRow) => u.resume_text,
  },

  Notification: {
    createdAt: (n: NotificationRow) => iso(n.created_at),
    read: (n: NotificationRow) => n.read_at != null,
    job: (n: NotificationRow, _: unknown, ctx: Context) => (n.job_id ? ctx.db.get(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`, [n.job_id]) : null),
    application: (n: NotificationRow, _: unknown, ctx: Context) =>
      n.application_id ? ctx.db.get("SELECT * FROM applications WHERE id = ?", [n.application_id]) : null,
  },
};
