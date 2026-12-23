import { CITIES, SKILLS, TITLES, type JobFilter, type Level } from "./vocab.js";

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
  "los angeles": "Los Angeles", la: "Los Angeles", denver: "Denver", atlanta: "Atlanta",
  "washington dc": "Washington", dc: "Washington", "mountain view": "Mountain View", "palo alto": "Palo Alto",
  "san jose": "San Jose", "san mateo": "San Mateo", "foster city": "Foster City", toronto: "Toronto",
  london: "London", dublin: "Dublin", bangalore: "Bengaluru", bengaluru: "Bengaluru", singapore: "Singapore",
};

const LEVEL_ALIASES: [RegExp, Level[]][] = [
  [/\b(intern|interns|internship|internships|co-?op)\b/, ["INTERN"]],
  [/\b(new[\s-]?grad(uate)?s?|entry[\s-]?level|junior|jr|early[\s-]career|university grad(uate)?s?)\b/, ["ENTRY"]],
  [/\b(senior|sr|staff|principal)\b/, ["SENIOR"]],
  [/\b(manager|director|head of)\b/, ["MANAGER"]],
];

// Words that carry no search meaning once the filters above have been taken out.
const STOPWORDS = new Set(("jobs job roles role positions position openings opening a an the in at for with using use and or of on to " +
  "any anything that paying pays pay salary over above least more than minimum min plus up from near me my developer engineer engineers " +
  "engineering k work home office person site remote hybrid level grad new entry jobs? roles?").split(" "));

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
  // Everything a filter consumes is blanked out here; what is left becomes full-text keywords.
  let rest = q;
  const take = (re: RegExp) => { rest = rest.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), " "); };

  for (const [re, title] of TITLE_ALIASES) {
    if (re.test(q)) { filter.titleContains = title; take(re); break; }
  }

  for (const [re, levels] of LEVEL_ALIASES) {
    if (re.test(q)) { filter.levels = levels; take(re); break; }
  }

  // Longest aliases first so "new york" wins over shorter matches.
  for (const alias of Object.keys(CITY_ALIASES).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(^|[^a-z])${alias.replace(".", "\\.")}([^a-z]|$)`);
    if (re.test(q)) {
      filter.location = CITY_ALIASES[alias];
      take(re);
      break;
    }
  }

  const onsite = /\b(not remote|no remote|on[\s-]?site|in[\s-]office|in person)\b/;
  const remote = /\b(remote|work from home|wfh)\b/;
  if (onsite.test(q)) { filter.remote = false; take(onsite); }
  else if (remote.test(q)) { filter.remote = true; take(remote); }

  const salary =
    q.match(/(?:over|above|at least|min(?:imum)?|more than|>=?|starting at)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?/) ??
    q.match(/\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:\+|or more|and up|plus)/);
  if (salary) {
    filter.minSalary = toDollars(salary[1], salary[2]);
    rest = rest.replace(salary[0], " ");
  }

  for (const token of Object.keys(SKILL_ALIASES).sort((a, b) => b.length - a.length)) {
    const escaped = token.replace(".", "\\.");
    if (new RegExp(`(^|[^a-z.])${escaped}([^a-z]|$)`).test(q)) {
      // "node" inside "node.js" is the same skill; skip short aliases that are part of a title word.
      filter.skill = SKILL_ALIASES[token];
      take(new RegExp(`(^|[^a-z.])${escaped}([^a-z]|$)`));
      break;
    }
  }

  const words = rest.replace(/[^a-z0-9+#.\s-]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOPWORDS.has(w) && !/^\$?\d/.test(w));
  if (words.length) filter.keywords = words.join(" ");
  return filter;
}

export const VOCAB = { SKILLS, CITIES, TITLES };
