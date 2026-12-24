import * as he from "he";
import sanitizeHtml from "sanitize-html";

export type Level = "INTERN" | "ENTRY" | "MID" | "SENIOR" | "MANAGER";
export type Category = "ENGINEERING" | "DATA_AI" | "PRODUCT" | "DESIGN" | "SALES_MARKETING" | "OPERATIONS" | "OTHER";

/** Sorts a job into a broad family from its title, falling back to its team name. */
export function categoryOf(title: string, department = ""): Category {
  const rules: [RegExp, Category][] = [
    [/\b(sales engineer|solutions engineer|solutions architect|customer engineer|support engineer)/i, "SALES_MARKETING"],
    [/\b(data scien|data engineer|data analy|analytics|machine learning|\bml\b|\bai\b|research scientist|applied scientist|statistic|nlp|computer vision|llm)/i, "DATA_AI"],
    [/\b(software|engineer|developer|sre|site reliability|devops|infrastructure|backend|frontend|front-end|back-end|full[\s-]?stack|mobile|ios|android|security engineer|firmware|platform)/i, "ENGINEERING"],
    [/\b(product manager|product management|product owner|program manager|technical program)/i, "PRODUCT"],
    [/\b(designer|design|ux|ui\b|user research)/i, "DESIGN"],
    [/\b(sales|account executive|account manager|business development|marketing|growth|partnerships|customer success|solutions)/i, "SALES_MARKETING"],
    [/\b(operations|finance|accounting|legal|counsel|recruit|people|hr\b|talent|support|logistics|facilities|workplace|payroll|tax)/i, "OPERATIONS"],
  ];
  for (const [re, c] of rules) if (re.test(title)) return c;
  for (const [re, c] of rules) if (re.test(department)) return c;
  return "OTHER";
}

const TECH_EXTRA = /\b(it\b|information technology|systems? admin|sysadmin|network|help ?desk|desktop support|technical support|tech support|security|cyber|qa\b|quality assurance|test(ing)? engineer|sdet|solutions? (engineer|architect)|sales engineer|customer engineer|support engineer|technical account|developer (advocate|relations)|database|cloud|technical writer)/i;

/** IT, software, data, product and design roles: what JobGraph is for. Other roles are not imported. */
export function isTechRole(title: string, department = ""): boolean {
  const c = categoryOf(title, department);
  return c === "ENGINEERING" || c === "DATA_AI" || c === "PRODUCT" || c === "DESIGN" || TECH_EXTRA.test(title);
}

/** A job in one shape, whichever board it came from. */
export type NormalizedJob = {
  externalId: string;
  title: string;
  location: string;
  remote: boolean;
  department: string;
  employmentType: string;
  level: Level;
  category: Category;
  salaryMin: number | null;
  salaryMax: number | null;
  postedAt: string; // YYYY-MM-DD
  applyUrl: string;
  descriptionHtml: string;
  descriptionText: string;
  skills: string[];
};

/** Keeps formatting tags and links only; strips scripts, styles, inline styles and event handlers. */
export function cleanHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "br", "ul", "ol", "li", "strong", "b", "em", "i", "u", "h2", "h3", "h4", "a", "div", "span", "blockquote"],
    allowedAttributes: { a: ["href", "target", "rel"] },
    allowedSchemes: ["https", "http", "mailto"],
    transformTags: { a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer" }) },
  }).replace(/(<p>\s*(&nbsp;|\s)*<\/p>)+/g, "");
}

export function htmlToText(html: string): string {
  return he.decode(sanitizeHtml(html.replace(/<\/(p|li|div|h\d)>/g, "\n"), { allowedTags: [], allowedAttributes: {} }))
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export function levelFromTitle(title: string): Level {
  const t = ` ${title.toLowerCase()} `;
  if (/\b(intern|internship|co-op|apprentice)\b/.test(t)) return "INTERN";
  if (/\b(manager|director|head of|vp|vice president|chief)\b/.test(t) && !/\bproduct manager\b|\bprogram manager\b|\baccount manager\b/.test(t)) return "MANAGER";
  if (/\b(senior|sr\.?|staff|principal|lead|distinguished|architect)\b/.test(t)) return "SENIOR";
  if (/\b(new grad|graduate|entry[\s-]level|junior|jr\.?|early career|associate|university|campus)\b/.test(t) || /\s(i|1)(\s|,|$)/.test(t)) return "ENTRY";
  return "MID";
}

export function isRemote(...parts: (string | null | undefined)[]): boolean {
  return parts.some((p) => !!p && /\bremote\b/i.test(p));
}

/** Finds a yearly salary range written in the text, like "$150,000 - $200,000" or "$150K–$200K". */
export function salaryFromText(text: string): { min: number; max: number } | null {
  const m = text.match(/\$\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?[kK])\s*(?:USD)?\s*(?:-|–|—|to)\s*\$?\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?[kK])/);
  if (!m) return null;
  const val = (s: string) => (/k/i.test(s) ? Math.round(parseFloat(s) * 1000) : Number(s.replace(/,/g, "")));
  const min = val(m[1]);
  const max = val(m[2]);
  if (min < 20000 || max < min || max > 2_000_000) return null; // hourly rates and noise
  return { min, max };
}

// Skills recognised in job text. Key: how it appears in text (regex source); value: display name.
const SKILL_PATTERNS: [RegExp, string][] = (
  [
    ["python", "Python"], ["java", "Java"], ["typescript", "TypeScript"], ["javascript", "JavaScript"],     ["rust", "Rust"], ["c\\+\\+", "C++"], ["c#", "C#"], ["scala", "Scala"], ["kotlin", "Kotlin"], ["swift", "Swift"], ["ruby", "Ruby"],
    ["react", "React"], ["node(\\.js|js)?", "Node.js"], ["graphql", "GraphQL"], ["sql", "SQL"], ["postgres(ql)?", "PostgreSQL"],
    ["mysql", "MySQL"], ["mongodb", "MongoDB"], ["redis", "Redis"], ["kafka", "Kafka"], ["spark", "Spark"], ["airflow", "Airflow"],
    ["dbt", "dbt"], ["snowflake", "Snowflake"], ["aws", "AWS"], ["gcp|google cloud", "GCP"], ["azure", "Azure"], ["docker", "Docker"],
    ["kubernetes|k8s", "Kubernetes"], ["terraform", "Terraform"], ["pytorch", "PyTorch"], ["tensorflow", "TensorFlow"],
    ["llms?|large language models?", "LLMs"], ["rag|retrieval[- ]augmented", "RAG"], ["machine learning", "Machine Learning"],
    ["deep learning", "Deep Learning"], ["nlp|natural language processing", "NLP"], ["computer vision", "Computer Vision"],
    ["tableau", "Tableau"], ["looker", "Looker"], ["power bi", "Power BI"], ["excel", "Excel"], ["a/b test(ing)?", "A/B Testing"],
    ["statistics|statistical", "Statistics"], ["linux", "Linux"], ["ci/cd", "CI/CD"], ["microservices", "Microservices"],
    ["distributed systems", "Distributed Systems"], ["rest(ful)? apis?", "REST APIs"], ["figma", "Figma"], ["salesforce", "Salesforce"],
  ] as [string, string][]
).map(([src, name]) => [new RegExp(`(^|[^a-z0-9+#])(${src})(?![a-z0-9+#])`, "i"), name]);

// "Go" is also an everyday word, so it only counts as written in a list of languages, or as "Golang".
SKILL_PATTERNS.push([/\b(golang|Golang)\b|\bGo(?=\s*(,|\/|\)|\bor\b|\band\b))|(?<=(,|\/|\()\s*)Go\b/, "Go"]);

export const SKILL_NAMES = SKILL_PATTERNS.map(([, n]) => n);

export function extractSkills(title: string, text: string): string[] {
  const hay = `${title}\n${text}`;
  return SKILL_PATTERNS.filter(([re]) => re.test(hay)).map(([, name]) => name);
}

export const isoDay = (d: string | number | Date) => new Date(d).toISOString().slice(0, 10);
