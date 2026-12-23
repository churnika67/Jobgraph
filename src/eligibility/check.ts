import { type Requirements, FUTURE, US_CLEARANCE } from "./extract.js";

export type WorkAuthorization = "US_CITIZEN" | "PERMANENT_RESIDENT" | "AUTHORIZED" | "STUDENT_VISA" | "NEEDS_SPONSORSHIP";

/** What the candidate told us about themselves. Any field can be missing. */
export type Profile = {
  workAuthorization: WorkAuthorization | null;
  graduation: string | null; // YYYY-MM
  yearsExperience: number | null;
  hasClearance: boolean;
};

export type Outcome = "PASS" | "WARN" | "FAIL" | "UNKNOWN";
export type Check = { kind: string; outcome: Outcome; message: string; quote: string };
export type Verdict = "ELIGIBLE" | "CHECK" | "NOT_ELIGIBLE" | "NEEDS_PROFILE";
export type Eligibility = { verdict: Verdict; summary: string; checks: Check[] };

/** Missing years of experience at or above this count as a knockout; a smaller gap is a stretch worth trying. */
export const YEARS_GAP_FAIL = 3;

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (ym: string) => `${MONTH[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const thisMonth = (now: Date) => now.toISOString().slice(0, 7);
const addMonths = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

const NEEDS_VISA = new Set<WorkAuthorization>(["STUDENT_VISA", "NEEDS_SPONSORSHIP"]);

/** Compares one job's rules with one candidate. Same rules as `eligibleSql`, so the filter and the badges agree. */
export function checkEligibility(req: Requirements | null, p: Profile, now = new Date()): Eligibility {
  const checks: Check[] = [];
  const auth = p.workAuthorization;
  for (const r of req?.items ?? []) {
    const add = (outcome: Outcome, message: string) => checks.push({ kind: r.kind, outcome, message, quote: r.quote });
    switch (r.kind) {
      case "NO_SPONSORSHIP": {
        if (!auth) add("UNKNOWN", "Mentions visa sponsorship. Add your work authorization to check it.");
        else if (!NEEDS_VISA.has(auth)) add("PASS", "Won't sponsor visas, but you don't need sponsorship.");
        else if (r.strength === "SOFT") add("WARN", "Says the company may not sponsor visas for this role. Ask the recruiter before you spend time on it.");
        else if (auth === "NEEDS_SPONSORSHIP") add("FAIL", "Won't sponsor visas, and you need sponsorship to work.");
        else if (FUTURE.test(r.quote)) add("FAIL", "Won't sponsor now or in the future, so OPT followed by an H-1B is ruled out.");
        else add("WARN", "Won't sponsor work visas. You could start on OPT, but there's no H-1B path here.");
        break;
      }
      case "SPONSORS":
        add("PASS", "Says it sponsors visas for this role.");
        break;
      case "US_CITIZEN":
        if (!auth) add("UNKNOWN", "Requires US citizenship. Add your work authorization to check it.");
        else add(auth === "US_CITIZEN" ? "PASS" : "FAIL", auth === "US_CITIZEN" ? "Requires US citizenship, which you have." : "Requires US citizenship.");
        break;
      case "US_PERSON":
        if (!auth) add("UNKNOWN", "Requires a US citizen or green card holder. Add your work authorization to check it.");
        else if (auth === "US_CITIZEN" || auth === "PERMANENT_RESIDENT") add("PASS", "Requires a US citizen or green card holder, which you are.");
        else add("FAIL", "Requires a US citizen or green card holder (export control rules).");
        break;
      case "CLEARANCE":
        if (r.active) {
          add(p.hasClearance ? "PASS" : "FAIL", p.hasClearance ? "Needs an active security clearance, which you have." : "Needs an active security clearance.");
        } else if (US_CLEARANCE.test(r.quote)) {
          if (p.hasClearance || auth === "US_CITIZEN") add("PASS", "You'd need to get a US security clearance, which US citizens can.");
          else if (!auth) add("UNKNOWN", "Needs a US security clearance, which requires US citizenship. Add your work authorization to check it.");
          else add("FAIL", "Needs a US security clearance, which requires US citizenship.");
        } else add(p.hasClearance ? "PASS" : "WARN", "Asks for a security clearance or the ability to get one.");
        break;
      case "GRAD_WINDOW": {
        const window = r.from && r.to ? `between ${monthLabel(r.from)} and ${monthLabel(r.to)}` : r.from ? `in ${monthLabel(r.from)} or later` : `by ${monthLabel(r.to!)}`;
        if (!p.graduation) add("UNKNOWN", `Wants people graduating ${window}. Add your graduation date to check it.`);
        else {
          const ok = (!r.from || p.graduation >= r.from) && (!r.to || p.graduation <= r.to);
          add(ok ? "PASS" : "FAIL", ok ? `Wants people graduating ${window}, and you graduate ${monthLabel(p.graduation)}.`
            : `Wants people graduating ${window}. You graduate ${monthLabel(p.graduation)}.`);
        }
        break;
      }
      case "ENROLLED": {
        const today = thisMonth(now);
        if (!p.graduation) add("UNKNOWN", "Requires you to be a current student. Add your graduation date to check it.");
        else if (p.graduation <= today) add("FAIL", `Requires a current student, and you ${p.graduation < today ? "graduated" : "graduate"} ${monthLabel(p.graduation)}.`);
        else if (p.graduation < addMonths(today, 9)) add("WARN", `Requires a current student. You graduate ${monthLabel(p.graduation)}, so check you'll still be enrolled during the role.`);
        else add("PASS", "Requires a current student, which you are.");
        break;
      }
      case "MIN_YEARS": {
        const y = p.yearsExperience;
        const label = `${r.years}+ year${r.years === 1 ? "" : "s"}`;
        if (y == null) add("UNKNOWN", `Asks for ${label} of experience. Add your years of experience to check it.`);
        else if (y >= r.years) add("PASS", `Asks for ${label} of experience, and you have ${y}.`);
        else if (r.years - y < YEARS_GAP_FAIL) add("WARN", `Asks for ${label} of experience and you have ${y}. A stretch, but people get hired with less.`);
        else add("FAIL", `Asks for ${label} of experience and you have ${y}.`);
        break;
      }
    }
  }
  const has = (o: Outcome) => checks.some((c) => c.outcome === o);
  const fails = checks.filter((c) => c.outcome === "FAIL");
  if (fails.length) return { verdict: "NOT_ELIGIBLE", summary: fails[0].message, checks };
  if (has("UNKNOWN")) return { verdict: "NEEDS_PROFILE", summary: checks.find((c) => c.outcome === "UNKNOWN")!.message, checks };
  if (has("WARN")) return { verdict: "CHECK", summary: checks.find((c) => c.outcome === "WARN")!.message, checks };
  return { verdict: "ELIGIBLE", summary: checks.length ? "Nothing in this posting rules you out." : "No knockout rules found in this posting.", checks };
}

/**
 * SQL that keeps only jobs this candidate is not ruled out of (no FAIL in `checkEligibility`).
 * Fields the candidate hasn't filled in don't filter anything.
 */
export function eligibleSql(p: Profile, now = new Date()): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  const tag = (t: string) => `COALESCE(jobs.requirements -> 'tags', '[]'::jsonb) @> '["${t}"]'::jsonb`;
  const auth = p.workAuthorization;
  if (auth === "NEEDS_SPONSORSHIP") parts.push(`NOT ${tag("NO_SPONSOR")}`);
  if (auth === "STUDENT_VISA") parts.push(`NOT ${tag("NO_SPONSOR_FUTURE")}`);
  if (auth && auth !== "US_CITIZEN") parts.push(`NOT ${tag("US_CITIZEN")}`);
  if (auth && auth !== "US_CITIZEN" && auth !== "PERMANENT_RESIDENT") parts.push(`NOT ${tag("US_PERSON")}`);
  if (!p.hasClearance) parts.push(`NOT ${tag("CLEARANCE_ACTIVE")}`);
  if (auth && auth !== "US_CITIZEN" && !p.hasClearance) parts.push(`NOT ${tag("CLEARANCE_US")}`);
  if (p.graduation) {
    parts.push(`COALESCE(jobs.requirements ->> 'gradFrom', '0000-00') <= ? AND COALESCE(jobs.requirements ->> 'gradTo', '9999-99') >= ?`);
    params.push(p.graduation, p.graduation);
    if (p.graduation <= thisMonth(now)) parts.push(`NOT ${tag("ENROLLED")}`);
  }
  if (p.yearsExperience != null) {
    parts.push(`COALESCE((jobs.requirements ->> 'minYears')::int, 0) - ? < ${YEARS_GAP_FAIL}`);
    params.push(p.yearsExperience);
  }
  return { sql: parts.length ? parts.join(" AND ") : "TRUE", params };
}
