import { GraphQLError } from "graphql";
import { createSchema, createYoga, type Plugin } from "graphql-yoga";
import depthLimit from "graphql-depth-limit";
import { typeDefs } from "./schema.js";
import { resolvers } from "./resolvers.js";
import { createLoaders, createNaiveLoaders } from "./loaders.js";
import { userIdFromHeader } from "./auth.js";
import { makePubSub } from "./pubsub.js";
import { RateLimiter, queryCost, costError } from "./limits.js";
import type { JobFilter } from "./search/vocab.js";
import type { DB } from "./db.js";

export const MAX_DEPTH = 6;
export const MAX_COST = 5000;
const PUBLIC_CODES = new Set(["BAD_USER_INPUT", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "RATE_LIMITED", "QUERY_TOO_EXPENSIVE"]);

export type ServerOptions = {
  batching?: boolean;
  llmParser?: (query: string) => Promise<JobFilter>;
  rateLimiter?: RateLimiter;
  maxCost?: number;
};

export function buildServer(db: DB, opts: ServerOptions = {}) {
  const batching = opts.batching ?? true;
  const pubsub = makePubSub();
  const rateLimiter = opts.rateLimiter ?? new RateLimiter();
  const maxCost = opts.maxCost ?? MAX_COST;

  const limits = <Plugin>{
    onValidate: ({ addValidationRule }) => addValidationRule(depthLimit(MAX_DEPTH)),
    onExecute: ({ args, setResultAndStopExecution }) => {
      const cost = queryCost(args.document, (args.variableValues ?? {}) as Record<string, unknown>);
      if (cost > maxCost) setResultAndStopExecution({ errors: [costError(cost, maxCost)] });
    },
  };

  return createYoga({
    schema: createSchema({ typeDefs, resolvers }),
    plugins: [limits],
    logging: false,
    // Client-facing errors carry one of these codes; anything else (a bug, a DB failure) is masked.
    maskedErrors: {
      maskError(error, message) {
        const e = error as { extensions?: { code?: string }; originalError?: { extensions?: { code?: string } } };
        const code = e.extensions?.code ?? e.originalError?.extensions?.code;
        if (code && PUBLIC_CODES.has(code)) return error as Error;
        return new GraphQLError(message, { extensions: { code: "INTERNAL_SERVER_ERROR" } });
      },
    },
    cors: { origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : "*", credentials: false },
    context: ({ request }) => {
      const userId = userIdFromHeader(request.headers.get("authorization"));
      return {
      db,
      userId,
      loaders: batching ? createLoaders(db, userId) : createNaiveLoaders(db, userId),
      pubsub,
      rateLimiter,
      llmParser: opts.llmParser,
      };
    },
  });
}
