import { createServer } from "node:http";
import { openDb, seed } from "./db.js";
import { buildServer } from "./server.js";

const db = openDb(process.env.DB_FILE ?? ":memory:");
const empty = (db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n === 0;
if (empty) seed(db);

// Plain-English search uses the free rules parser. An LLM parser can be plugged in through
// buildServer's llmParser option; it falls back to the rules parser if a call fails.
const port = Number(process.env.PORT ?? 4000);
createServer(buildServer(db)).listen(port, () => {
  console.log(`JobGraph API on http://localhost:${port}/graphql`);
});
