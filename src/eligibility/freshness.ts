/**
 * Is this job real and current? Signals JobGraph can see because it checks every board daily:
 * how long the job has been up, whether the posting is a talent pool, whether it was taken down
 * and put back, and when it was last seen on the company's own site.
 */
export type FreshnessLevel = "NEW" | "ACTIVE" | "LONG_OPEN" | "STALE" | "EVERGREEN";
export type Freshness = { level: FreshnessLevel; label: string; detail: string; daysOpen: number; lastCheckedAt: string | null; reposts: number; quote: string | null };

export const STALE_DAYS = 180;
export const LONG_OPEN_DAYS = 60;

const EVERGREEN_TITLE = /\b(talent (community|pool|network)|general application|evergreen|future opportunit\w*|expression of interest|join our team(?! as)|open application)\b/i;
const EVERGREEN_TEXT = /\b(your (profile|application|resume) (goes|will go|will be added) (directly )?(in)?to our (internal )?talent (community|pool|network)|this (is not|isn't) (an?|a current) (active|open|specific) (role|opening|position|requisition)|no (current|immediate) open(ing|ings)|evergreen (role|position|requisition|posting|req)|we are not currently hiring for this)\b/i;

/** The sentence that says the posting is a talent pool, if any. */
export function evergreenQuote(title: string, sentences: string[]): string | null {
  if (EVERGREEN_TITLE.test(title)) return title;
  return sentences.find((s) => EVERGREEN_TEXT.test(s)) ?? null;
}

const months = (d: number) => Math.round(d / 30);
/** "4 months", or "2 years" past two years. */
const span = (d: number) => (d >= 730 ? `${Math.floor(d / 365)} years` : `${months(d)} months`);

export function freshness(job: { posted_at: string; last_seen_at: string | Date | null; source: string; reopened: number },
  evergreen: string | null, reposts: number, now = new Date()): Freshness {
  const daysOpen = Math.max(0, Math.floor((now.getTime() - new Date(`${job.posted_at}T00:00:00Z`).getTime()) / 86_400_000));
  const lastCheckedAt = job.last_seen_at ? new Date(job.last_seen_at).toISOString() : null;
  const back = reposts + job.reopened;
  const base = { daysOpen, lastCheckedAt, reposts: back, quote: evergreen };
  const repostNote = back ? ` It was taken down and posted again ${back === 1 ? "once" : `${back} times`}.` : "";
  if (evergreen) return { ...base, level: "EVERGREEN", label: "Talent pool", detail: "This looks like a talent pool, not a specific opening. Applying adds you to a list for future roles." };
  if (daysOpen > STALE_DAYS) return { ...base, level: "STALE", label: `Open ${span(daysOpen)}`,
    detail: `Long-open postings are often filled, on hold or always-open pipeline roles. Worth asking a recruiter before spending time on it.${repostNote}` };
  if (daysOpen > LONG_OPEN_DAYS || back) return { ...base, level: "LONG_OPEN", label: back ? "Reposted" : `Open ${months(daysOpen)} months`,
    detail: `Up for ${daysOpen} days.${repostNote}`.trim() };
  if (daysOpen <= 7) return { ...base, level: "NEW", label: daysOpen === 0 ? "Posted today" : "New this week", detail: `Posted ${daysOpen === 0 ? "today" : `${daysOpen} days ago`}. Early applicants get read first.` };
  return { ...base, level: "ACTIVE", label: `Open ${daysOpen} days`, detail: `Up for ${daysOpen} days.` };
}

/** SQL for the "hide stale" filter, matching `freshness`: not a talent pool, and up for at most STALE_DAYS. */
export const FRESH_SQL = `(jobs.posted_at >= CURRENT_DATE - ${STALE_DAYS} AND (jobs.requirements ->> 'evergreen') IS NULL)`;
