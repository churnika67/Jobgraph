import { GOOGLE_CLIENT_ID, GoogleVerifier, googleVerifier } from "./google.js";
import { GraphQLError } from "graphql";
import { createSchema, createYoga, type Plugin } from "graphql-yoga";
import depthLimit from "graphql-depth-limit";
import { typeDefs } from "./schema.js";
import { resolvers } from "./resolvers.js";
import { createLoaders, createNaiveLoaders } from "./loaders.js";
import { userIdFromHeader } from "./auth.js";
import { makePubSub, type PubSub } from "./pubsub.js";
import { RateLimiter, queryCost, costError } from "./limits.js";
import type { Fetch } from "./ingest/boards.js";
import type { JobFilter } from "./search/vocab.js";
import type { DB } from "./db.js";
import { Matcher } from "./match/matcher.js";

export const MAX_DEPTH = 6;
export const MAX_COST = 5000;
const PUBLIC_CODES = new Set(["BAD_USER_INPUT", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "RATE_LIMITED", "QUERY_TOO_EXPENSIVE"]);

export type ServerOptions = {
  batching?: boolean;
  llmParser?: (query: string) => Promise<JobFilter>;
  rateLimiter?: RateLimiter;
  maxCost?: number;
  /** Resume matcher, or a function that makes one for the database (tests use this to reach it). */
  matcher?: Matcher | ((db: DB) => Matcher);
  /** How company lookups reach the job feeds (tests pass a fake). */
  fetchFn?: Fetch;
  /** Shared with background jobs (saved-search alerts) so their notifications arrive live. */
  pubsub?: PubSub;
  /** Google sign-in. Defaults to GOOGLE_CLIENT_ID and Google's real token check; tests pass a fake. */
  google?: { clientId: string | null; verify: GoogleVerifier | null };
};

const ORIGINS = process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",").map((o) => o.trim()) : null;
function corsOrigin(request: Request) {
  const origin = request.headers.get("origin") ?? "";
  if (!ORIGINS) return "*";
  return ORIGINS.includes(origin) ? origin : ORIGINS[0];
}

export function buildServer(db: DB, opts: ServerOptions = {}) {
  const batching = opts.batching ?? true;
  const pubsub = opts.pubsub ?? makePubSub();
  const rateLimiter = opts.rateLimiter ?? new RateLimiter();
  const maxCost = opts.maxCost ?? MAX_COST;
  const google = opts.google ?? { clientId: GOOGLE_CLIENT_ID, verify: GOOGLE_CLIENT_ID ? googleVerifier(GOOGLE_CLIENT_ID) : null };
  const matcher = typeof opts.matcher === "function" ? opts.matcher(db) : opts.matcher ?? new Matcher(db);

  const limits = <Plugin>{
    onValidate: ({ addValidationRule }) => addValidationRule(depthLimit(MAX_DEPTH)),
    onExecute: ({ args, setResultAndStopExecution }) => {
      const cost = queryCost(args.document, (args.variableValues ?? {}) as Record<string, unknown>);
      if (cost > maxCost) setResultAndStopExecution({ errors: [costError(cost, maxCost)] });
    },
  };

  // GET /files/resume/<userId>: the file itself, for its owner or for an employer the person applied to with Easy Apply.
  const files = <Plugin>{
    async onRequest({ request, url, endResponse, fetchAPI }) {
      const m = url.pathname.match(/^\/files\/resume\/(\d+)$/);
      if (!m) return;
      const respond = (status: number, body: BodyInit | null, headers: Record<string, string> = {}) =>
        endResponse(new fetchAPI.Response(body, { status, headers: { "access-control-allow-origin": corsOrigin(request), ...headers } }));
      if (request.method === "OPTIONS")
        return respond(204, null, { "access-control-allow-headers": "authorization", "access-control-allow-methods": "GET" });
      const viewerId = userIdFromHeader(request.headers.get("authorization"));
      if (viewerId == null) return respond(401, "Sign in to download resumes.");
      const ownerId = Number(m[1]);
      const allowed =
        viewerId === ownerId ||
        !!(await db.get(
          `SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id JOIN users v ON v.id = ?
           WHERE a.user_id = ? AND a.kind = 'EASY_APPLY' AND v.role = 'EMPLOYER' AND v.company_id = j.company_id LIMIT 1`,
          [viewerId, ownerId],
        ));
      if (!allowed) return respond(403, "You can't download this resume.");
      const r = await db.get<{ resume_file: Uint8Array | null; resume_filename: string | null }>(
        "SELECT resume_file, resume_filename FROM users WHERE id = ?", [ownerId]);
      if (!r?.resume_file) return respond(404, "No resume on file.");
      const name = (r.resume_filename ?? "resume").replace(/[^\w.\- ]/g, "_");
      const type = name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "text/plain; charset=utf-8";
      return respond(200, new Uint8Array(r.resume_file), {
        "content-type": type,
        "content-disposition": `inline; filename="${name}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      });
    },
  };

  return createYoga({
    schema: createSchema({ typeDefs, resolvers }),
    plugins: [files, limits],
    logging: false,
    // Client-facing errors carry one of these codes; anything else (a bug, a DB failure) is masked.
    maskedErrors: {
      maskError(error, message) {
        const e = error as { extensions?: { code?: string }; originalError?: { extensions?: { code?: string } } };
        const code = e.extensions?.code ?? e.originalError?.extensions?.code;
        if (code && PUBLIC_CODES.has(code)) return error as Error;
        // Unexpected: keep the details in the server log, never in the response.
        console.error("Unexpected error:", (error as { originalError?: unknown }).originalError ?? error);
        return new GraphQLError(message, { extensions: { code: "INTERNAL_SERVER_ERROR" } });
      },
    },
    cors: { origin: ORIGINS ?? "*", credentials: false },
    context: ({ request }) => {
      const userId = userIdFromHeader(request.headers.get("authorization"));
      // Render puts the caller's address first in x-forwarded-for.
      const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
      return {
      ip,
      fetchFn: opts.fetchFn,
      db,
      userId,
      loaders: batching ? createLoaders(db, userId) : createNaiveLoaders(db, userId),
      pubsub,
      rateLimiter,
      llmParser: opts.llmParser,
      matcher,
      google,
      };
    },
  });
}
