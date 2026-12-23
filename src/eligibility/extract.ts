/**
 * Reads the knockout rules hidden in a job posting: visa sponsorship, citizenship and clearance,
 * graduation windows, enrollment and minimum years of experience. Each rule keeps the sentence it
 * came from, so the app can quote it word for word.
 */
import { evergreenQuote } from "./freshness.js";

export const EXTRACTOR_VERSION = 5;

export type Requirement =
  | { kind: "NO_SPONSORSHIP"; strength: "HARD" | "SOFT"; quote: string }
  | { kind: "SPONSORS"; quote: string }
  | { kind: "US_CITIZEN"; quote: string }
  | { kind: "US_PERSON"; quote: string }
  | { kind: "CLEARANCE"; active: boolean; quote: string }
  | { kind: "GRAD_WINDOW"; from: string | null; to: string | null; quote: string }
  | { kind: "ENROLLED"; quote: string }
  | { kind: "MIN_YEARS"; years: number; quote: string };

/**
 * `items` keep the quotes for display. The other fields are a flat summary that SQL can filter on
 * (the "only jobs I can get" filter), and they follow the same rules as `checkEligibility`.
 */
export type Requirements = {
  v: number;
  items: Requirement[];
  tags: Tag[];
  gradFrom: string | null;
  gradTo: string | null;
  minYears: number | null;
  /** The sentence (or title) saying the posting is a talent pool rather than an opening. */
  evergreen: string | null;
};
export type Tag = "NO_SPONSOR" | "NO_SPONSOR_FUTURE" | "MAY_NOT_SPONSOR" | "US_CITIZEN" | "US_PERSON" | "CLEARANCE_ACTIVE" | "CLEARANCE_US" | "ENROLLED";

/** Says "no sponsorship now or later", which rules out F-1 OPT holders who will need an H-1B. */
export const FUTURE = /\b(future|now or|at any time|f-?1|opt\b|cpt\b|student visa|continuing and permanent|permanent basis|ever)\b/i;
/** A US clearance, which needs US citizenship to obtain. */
export const US_CLEARANCE = /\b(u\.?\s?s\.?|united states|american|ts\/sci|top secret|dod|dhs|federal|government secret)\b/i;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  spring: 5, summer: 8, fall: 12, autumn: 12, winter: 12,
};

/** Splits posting text into sentences short enough to quote. */
export function sentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z(])|(?<=[a-z][.!?]\)?)(?=[A-Z#])|(?<=\d)(?=[A-Z][a-z]{2,}\s)|\s*#LI-\S+\s*/)
    .map((s) => s.replace(/^[\s\-•*·]+/, "").replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 3);
}

const OPTIONAL = /\b(a plus|is a bonus|preferred|nice to have|nice-to-have|desired|desirable|not (a )?requir\w*|not necessary|beneficial|encouraged|helpful|advantage)\b/i;
/** The sentence, or for a run-on sentence the part around `near`, so the quote shows the rule itself. */
function quote(s: string, near?: RegExp): string {
  if (s.length <= 300) return s;
  const at = near ? Math.max(0, s.search(near)) : 0;
  const start = Math.max(0, Math.min(at - 120, s.length - 297));
  return (start > 0 ? "…" : "") + s.slice(start, start + 297).trim() + (start + 297 < s.length ? "…" : "");
}

const VISA = /\b(visa|h-?1b|immigration|work (authori[sz]ation|permit)|employment authori[sz]ation|f-?1|opt\b|green card)/i;
const SPONSOR_WORD = /\bsponsor(ship|ing|ed)?\b/i;
const EXPORT = /\bexport (license|control|law)/i;
const NEG = /\b(not|unable|cannot|can't|won't|no|without|neither|nor)\b/i;
const HARD_NEG = /\b(will not|won't|unable to|cannot|can't|do(es)? not|is not|are not|not (be )?(available|offered|provided|possible|eligible|able)|no (visa )?sponsorship|without (the )?(need for |requiring )?(current or future |future |any )?(visa |employer |company )?sponsorship|now or in the future|now or at any time in the future|current or future)\b/i;
const SOFT_NEG = /\b(may not|might not|may be unable|not be able to .*at this time|limited)\b/i;
const SPONSOR_YES = /\b(sponsorship (is|may be|will be) (available|provided|offered)|(will|can|able to) sponsor|we sponsor|offer(s)? (visa )?sponsorship|sponsorship (is )?available)\b/i;

function sponsorship(s: string): Requirement | null {
  if (!SPONSOR_WORD.test(s) || EXPORT.test(s)) return null;
  // "sponsor" must be about work visas, not events, executives or benefits.
  const aboutVisa = VISA.test(s) || /\b(authori[sz]ed to work|legally (authorized|eligible) to work|right to work)\b/i.test(s) || /\b(visa )?sponsorship (is )?not available\b/i.test(s);
  if (!aboutVisa) return null;
  if (NEG.test(s) || SOFT_NEG.test(s)) {
    if (SOFT_NEG.test(s) && !/\b(will not|won't|unable to|cannot|does not|do not|is not available|now or in the future|current or future|without (company |employer )?sponsorship)\b/i.test(s)) {
      return { kind: "NO_SPONSORSHIP", strength: "SOFT", quote: quote(s, SPONSOR_WORD) };
    }
    if (HARD_NEG.test(s)) return { kind: "NO_SPONSORSHIP", strength: "HARD", quote: quote(s, SPONSOR_WORD) };
    return { kind: "NO_SPONSORSHIP", strength: "SOFT", quote: quote(s, SPONSOR_WORD) };
  }
  if (SPONSOR_YES.test(s)) return { kind: "SPONSORS", quote: quote(s, SPONSOR_WORD) };
  return null;
}

function citizenship(s: string): Requirement | null {
  if (OPTIONAL.test(s)) return null;
  if (/\b(itar|export control|u\.?\s?s\.? persons?\b|us persons?\b)/i.test(s) && /\b(must|require|required|eligib|only|need)/i.test(s) && /\bperson/i.test(s)) {
    return { kind: "US_PERSON", quote: quote(s, /person/i) };
  }
  if (/\b(u\.?\s?s\.?|united states|american) citizen(ship|s)?\b/i.test(s) && /\b(must|require|required|only|eligib|need|mandatory)\b/i.test(s)) {
    if (/\b(permanent resident|green card|lawful permanent|or (a )?u\.?\s?s\.? person)\b/i.test(s)) return { kind: "US_PERSON", quote: quote(s, /citizen/i) };
    return { kind: "US_CITIZEN", quote: quote(s, /citizen/i) };
  }
  return null;
}

function clearance(s: string): Requirement | null {
  const CL = /\b(security clearance|clearance|ts\/sci|top secret|public trust (position|clearance|eligib\w*)|polygraph)\b/i;
  if (!CL.test(s) || /\b(polygraph protection act|background check)/i.test(s) || OPTIONAL.test(s)) return null;
  if (!/\b(secret|ts|sci|security|public trust|dod|government|federal|poly)/i.test(s)) return null;
  // Must read as a condition of the job, not a description of the team's work.
  if (!/\b(clearance|cleared|eligib\w*|obtain|hold|holding|active|current|require\w*|must|ability)\b/i.test(s.replace(/security clearance|clearance/gi, (m) => (m === s.match(CL)?.[0] ? "" : m)))
      && !/^(active |current )?(us |u\.s\. )?(top secret|ts\/sci|secret|security clearance)/i.test(s)) return null;
  const canObtain = /\b(ability|able|willing(ness)?|eligib\w*|obtain|undergo)\b/i.test(s);
  const active = /\b(active|current|existing|hold|holding|possess|maintain)\b/i.test(s) && !canObtain;
  return { kind: "CLEARANCE", active, quote: quote(s, CL) };
}

const DATE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|autumn|winter)?\.?\s*(?:of\s+)?'?((?:20)?\d\d)\b/gi;

function monthOf(m: string | undefined, fallback: number): number {
  return m ? MONTHS[m.toLowerCase().replace(/\.$/, "")] ?? MONTHS[m.toLowerCase().slice(0, 3)] ?? fallback : fallback;
}

/** "graduating between December 2027 and June 2028" -> { from: "2027-12", to: "2028-06" }. */
function gradWindow(s: string): Requirement | null {
  if (!/\bgraduat(e|es|ing|ion)\b/i.test(s)) return null;
  if (/\b(degree|bachelor|master|ph\.?d)\b.*\b(or equivalent|preferred)\b/i.test(s) && !/\b20\d\d\b/.test(s)) return null;
  const dates: { y: number; m: number | null }[] = [];
  for (const m of s.matchAll(DATE)) {
    let y = Number(m[2]);
    if (y < 100) {
      if (!m[1] && !/'/.test(m[0])) continue; // a bare two-digit number is not a year
      y += 2000;
    }
    if (y < 2020 || y > 2035) continue;
    dates.push({ y, m: m[1] ? monthOf(m[1], 0) : null });
  }
  if (!dates.length) return null;
  const fmt = (d: { y: number; m: number | null }, end: boolean) => `${d.y}-${String(d.m ?? (end ? 12 : 1)).padStart(2, "0")}`;
  const before = /\b(before|by|no later than|prior to|or earlier)\b/i;
  const after = /\b(after|from|on or after|no earlier than|or later|and later|onwards?)\b/i;
  if (dates.length >= 2) {
    const sorted = [...dates].sort((a, b) => a.y - b.y || (a.m ?? 0) - (b.m ?? 0));
    return { kind: "GRAD_WINDOW", from: fmt(sorted[0], false), to: fmt(sorted[sorted.length - 1], true), quote: quote(s) };
  }
  const d = dates[0];
  if (before.test(s) && !after.test(s)) return { kind: "GRAD_WINDOW", from: null, to: fmt(d, true), quote: quote(s, /graduat/i) };
  if (after.test(s) && !before.test(s)) return { kind: "GRAD_WINDOW", from: fmt(d, false), to: null, quote: quote(s, /graduat/i) };
  return { kind: "GRAD_WINDOW", from: fmt(d, false), to: fmt(d, true), quote: quote(s, /graduat/i) };
}

function enrolled(s: string): Requirement | null {
  if (OPTIONAL.test(s) || /\bor (a )?recent(ly)? (grad|graduated|graduate)/i.test(s)) return null;
  if (/\b(currently enrolled|currently pursuing|must be enrolled|enrolled (full[- ]time )?in (a|an|your)|returning to (school|university|your studies)|return to (school|university|your studies|campus)|at least one (semester|quarter|term) (of school )?(remaining|left)|continuing student)/i.test(s)) {
    return { kind: "ENROLLED", quote: quote(s, /enrolled|pursuing|return/i) };
  }
  return null;
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15 };
function minYears(s: string): Requirement | null {
  if (OPTIONAL.test(s) || /\b(bonus|ideally|plus|in a row|named|ranked|award\w*|best places?|best workplaces?|anniversary)\b/i.test(s)) return null;
  const m = s.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen)\s*(?:\+|\(\d+\)\s*\+?)?\s*(?:or more\s+|plus\s+)?(?:\s*-\s*\d{1,2}\s*)?(?:full[- ]time\s+)?years?\b(?:\s+of)?(?:\s+[\w&/-]+){0,4}?\s+(?:experience|exp\b|working|building|in (?:a |an )?\w+)/i);
  if (!m) return null;
  const years = WORDS[m[1].toLowerCase()] ?? Number(m[1]);
  if (!years || years > 20) return null;
  if (/^\S+\s*\+?\s*years? of (university|college|school|undergraduate|graduate|study|studies|education|coursework)/i.test(m[0])) return null;
  if (/\b(company|we|our|founded|history|decades?|team has|over the (past|last)|in the last|for the (past|last))\b/i.test(s.slice(0, s.indexOf(m[0]) + m[0].length))) return null;
  return { kind: "MIN_YEARS", years, quote: quote(s, /years?/i) };
}

export function extractRequirements(text: string, title = ""): Requirements {
  const all = sentences(text);
  const items: Requirement[] = [];
  const seen = new Set<string>();
  let years: Requirement | null = null;
  for (const s of all) {
    for (const r of [sponsorship(s), citizenship(s), clearance(s), gradWindow(s), enrolled(s)]) {
      if (!r) continue;
      const key = r.kind + ("strength" in r ? r.strength : "");
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(r);
    }
    const y = minYears(s);
    // The first stated minimum is the main bar; later ones are usually narrower ("2+ years of it in management").
    if (y && !years) years = y;
  }
  if (years) items.push(years);
  // A hard "no sponsorship" outranks a soft one, and either outranks "we sponsor".
  const hard = items.some((r) => r.kind === "NO_SPONSORSHIP" && r.strength === "HARD");
  const kept = items.filter((r) => !(hard && r.kind === "NO_SPONSORSHIP" && r.strength === "SOFT"));
  const tags = new Set<Tag>();
  let gradFrom: string | null = null;
  let gradTo: string | null = null;
  let min: number | null = null;
  for (const r of kept) {
    if (r.kind === "NO_SPONSORSHIP") {
      if (r.strength === "SOFT") tags.add("MAY_NOT_SPONSOR");
      else {
        tags.add("NO_SPONSOR");
        if (FUTURE.test(r.quote)) tags.add("NO_SPONSOR_FUTURE");
      }
    }
    if (r.kind === "US_CITIZEN") tags.add("US_CITIZEN");
    if (r.kind === "US_PERSON") tags.add("US_PERSON");
    if (r.kind === "CLEARANCE") {
      if (r.active) tags.add("CLEARANCE_ACTIVE");
      else if (US_CLEARANCE.test(r.quote)) tags.add("CLEARANCE_US");
    }
    if (r.kind === "ENROLLED") tags.add("ENROLLED");
    if (r.kind === "GRAD_WINDOW") ({ from: gradFrom, to: gradTo } = r);
    if (r.kind === "MIN_YEARS") min = r.years;
  }
  return { v: EXTRACTOR_VERSION, items: kept, tags: [...tags], gradFrom, gradTo, minYears: min, evergreen: evergreenQuote(title, all) };
}
