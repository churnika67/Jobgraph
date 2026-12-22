import { CITIES, SKILLS, TITLES, type JobFilter } from "./vocab.js";

// Deterministic parser for plain-English job searches. Runs with no API key and is the
// fallback whenever the LLM parser is off or fails.

const SKILL_ALIASES: Record<string, string> = {
  python: "Python", typescript: "TypeScript", ts: "TypeScript", react: "React", reactjs: "React",
  "node.js": "Node.js", nodejs: "Node.js", node: "Node.js", sql: "SQL", graphql: "GraphQL",
  aws: "AWS", docker: "Docker", kubernetes: "Kubernetes", k8s: "Kubernetes", java: "Java",
  spark: "Spark", pyspark: "Spark", pytorch: "PyTorch", torch: "PyTorch", llm: "LLMs", llms: "LLMs",
  rag: "RAG", postgres: "PostgreSQL", postgresql: "PostgreSQL", kafka: "Kafka",
};

const CITY_ALIASES: Record<string, string> = {
  "new york": "New York", nyc: "New York", manhattan: "New York",
  "san francisco": "San Francisco", sf: "San Francisco", "bay area": "San Francisco",
  seattle: "Seattle", austin: "Austin", boston: "Boston", chicago: "Chicago",
};

const TITLE_ALIASES: [RegExp, string][] = [
  [/\bfull[\s-]?stack\b/, "Full Stack Engineer"],
  [/\bback[\s-]?end\b/, "Backend Engineer"],
  [/\bdata engineer(ing)?\b/, "Data Engineer"],
  [/\bdata scien(ce|tist)s?\b/, "Data Scientist"],
  [/\b(ml|machine learning) engineer(ing)?\b/, "ML Engineer"],
  [/\bai engineer(ing)?\b/, "AI Engineer"],
  [/\b(software engineer(ing)?|swe|software developer)\b/, "Software Engineer"],
];

function toDollars(amount: string, suffix: string | undefined): number {
  const n = Number(amount.replace(/,/g, ""));
  if (suffix?.toLowerCase() === "k") return n * 1000;
  return n < 1000 ? n * 1000 : n; // "150" in a salary phrase means 150k
}

export function parseWithRules(query: string): JobFilter {
  const q = ` ${query.toLowerCase()} `;
  const filter: JobFilter = {};

  for (const [re, title] of TITLE_ALIASES) {
    if (re.test(q)) { filter.titleContains = title; break; }
  }

  // Longest aliases first so "new york" wins over shorter matches.
  for (const alias of Object.keys(CITY_ALIASES).sort((a, b) => b.length - a.length)) {
    if (new RegExp(`(^|[^a-z])${alias.replace(".", "\\.")}([^a-z]|$)`).test(q)) {
      filter.location = CITY_ALIASES[alias];
      break;
    }
  }

  if (/\b(not remote|no remote|on[\s-]?site|in[\s-]office|in person)\b/.test(q)) filter.remote = false;
  else if (/\b(remote|work from home|wfh)\b/.test(q)) filter.remote = true;

  const salary =
    q.match(/(?:over|above|at least|min(?:imum)?|more than|>=?|starting at)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?/) ??
    q.match(/\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:\+|or more|and up|plus)/);
  if (salary) filter.minSalary = toDollars(salary[1], salary[2]);

  for (const token of Object.keys(SKILL_ALIASES).sort((a, b) => b.length - a.length)) {
    const escaped = token.replace(".", "\\.");
    if (new RegExp(`(^|[^a-z.])${escaped}([^a-z]|$)`).test(q)) {
      // "node" inside "node.js" is the same skill; skip short aliases that are part of a title word.
      filter.skill = SKILL_ALIASES[token];
      break;
    }
  }

  return filter;
}

export const VOCAB = { SKILLS, CITIES, TITLES };
