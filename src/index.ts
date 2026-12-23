import { createServer } from "node:http";
import { openDb, seed } from "./db.js";
import { buildServer } from "./server.js";

if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  console.error("JWT_SECRET must be set in production.");
  process.exit(1);
}

// DATABASE_URL points at PostgreSQL (for example Neon). Without it, an in-process PostgreSQL
// (PGlite) is used, in memory or in PGLITE_DIR, so the app runs with no setup.
const db = await openDb();
const { n } = (await db.get<{ n: number }>("SELECT COUNT(*)::int AS n FROM jobs"))!;
if (n === 0 && process.env.SEED !== "0") {
  await seed(db);
  console.log("Seeded demo data.");
}

// Plain-English search uses the free rules parser. An LLM parser can be plugged in through
// buildServer's llmParser option; it falls back to the rules parser if a call fails.
const port = Number(process.env.PORT ?? 4000);
const server = createServer(buildServer(db)).listen(port, () => {
  console.log(`JobGraph API on http://localhost:${port}/graphql (${process.env.DATABASE_URL ? "PostgreSQL" : "PGlite"})`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    server.close();
    server.closeAllConnections();
    db.close().finally(() => process.exit(0));
  });
}
