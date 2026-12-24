import * as he from "he";
import type { Board } from "./sources.js";
import { categoryOf, cleanHtml, extractSkills, htmlToText, isRemote, isoDay, levelFromTitle, salaryFromText, type NormalizedJob } from "./normalize.js";

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
/** Decides which postings to keep, by title and department. */
export type Keep = (title: string, department: string) => boolean;

async function getJson(fetchFn: Fetch, url: string) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.json();
}

type GreenhouseJob = {
  id: number; title: string; absolute_url: string; updated_at: string; first_published?: string;
  location?: { name?: string }; content?: string; departments?: { name: string }[];
  pay_input_ranges?: { min_cents: number; max_cents: number; currency_type: string }[];
};

/** Runs `fn` over `items`, `n` at a time. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

export async function fetchGreenhouse(board: Board, fetchFn: Fetch, keep: Keep = () => true): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const base = `https://boards-api.greenhouse.io/v1/boards/${board.token}`;
  const info = await getJson(fetchFn, base).catch(() => ({ content: "" }));
  let raw: GreenhouseJob[];
  if (board.perJob) {
    // Very large boards (tens of MB with every description inline): list the titles, then fetch only kept jobs.
    const list = (await getJson(fetchFn, `${base}/jobs`)).jobs as GreenhouseJob[];
    const wanted = list.filter((j) => keep(j.title, ""));
    raw = (await pool(wanted, 4, (j) => getJson(fetchFn, `${base}/jobs/${j.id}?pay_transparency=true`).catch(() => null)))
      .filter((j): j is GreenhouseJob => !!j);
  } else {
    raw = (await getJson(fetchFn, `${base}/jobs?content=true&pay_transparency=true`)).jobs;
  }
  const jobs = raw.map((j): NormalizedJob => {
    const html = cleanHtml(he.decode(j.content ?? ""));
    const text = htmlToText(html);
    const location = j.location?.name?.trim() || "Unspecified";
    const pay = j.pay_input_ranges?.find((p) => p.currency_type === "USD" && p.max_cents >= 2_000_000);
    const salary = pay ? { min: Math.round(pay.min_cents / 100), max: Math.round(pay.max_cents / 100) } : salaryFromText(text);
    return {
      externalId: String(j.id),
      title: j.title.trim(),
      location,
      remote: isRemote(location, j.title),
      department: j.departments?.[0]?.name ?? "",
      employmentType: /\bintern/i.test(j.title) ? "Internship" : "Full-time",
      level: levelFromTitle(j.title),
      category: categoryOf(j.title, j.departments?.[0]?.name),
      salaryMin: salary?.min ?? null,
      salaryMax: salary?.max ?? null,
      postedAt: isoDay(j.first_published ?? j.updated_at),
      applyUrl: j.absolute_url,
      descriptionHtml: html,
      descriptionText: text,
      skills: extractSkills(j.title, text),
    };
  });
  return { about: htmlToText(he.decode(info.content ?? "")).slice(0, 1500), jobs };
}

type LeverJob = {
  id: string; text: string; hostedUrl: string; applyUrl?: string; createdAt: number; workplaceType?: string;
  categories?: { location?: string; team?: string; department?: string; commitment?: string };
  description?: string; lists?: { text: string; content: string }[]; additional?: string;
  salaryRange?: { min: number; max: number; currency: string; interval: string };
};

export async function fetchLever(board: Board, fetchFn: Fetch): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const list = (await getJson(fetchFn, `https://api.lever.co/v0/postings/${board.token}?mode=json`)) as LeverJob[];
  const jobs = list.map((j): NormalizedJob => {
    const sections = (j.lists ?? []).map((l) => `<h3>${he.escape(l.text)}</h3><ul>${l.content}</ul>`).join("");
    const html = cleanHtml(`${j.description ?? ""}${sections}${j.additional ?? ""}`);
    const text = htmlToText(html);
    const location = j.categories?.location?.trim() || "Unspecified";
    const s = j.salaryRange;
    const salary = s && s.currency === "USD" && s.interval === "per-year-salary" ? { min: s.min, max: s.max } : salaryFromText(text);
    return {
      externalId: j.id,
      title: j.text.trim(),
      location,
      remote: j.workplaceType === "remote" || isRemote(location, j.text),
      department: j.categories?.team ?? j.categories?.department ?? "",
      employmentType: j.categories?.commitment ?? "Full-time",
      level: levelFromTitle(j.text),
      category: categoryOf(j.text, j.categories?.team ?? j.categories?.department),
      salaryMin: salary?.min ?? null,
      salaryMax: salary?.max ?? null,
      postedAt: isoDay(j.createdAt),
      applyUrl: j.applyUrl ?? j.hostedUrl,
      descriptionHtml: html,
      descriptionText: text,
      skills: extractSkills(j.text, text),
    };
  });
  return { about: "", jobs };
}

type AshbyJob = {
  id: string; title: string; department?: string; team?: string; employmentType?: string; location?: string;
  isListed?: boolean; isRemote?: boolean; workplaceType?: string; publishedAt: string; jobUrl: string; applyUrl?: string;
  descriptionHtml?: string;
  compensation?: { summaryComponents?: { compensationType: string; interval: string; currencyCode: string; minValue: number | null; maxValue: number | null }[] };
};

export async function fetchAshby(board: Board, fetchFn: Fetch, keep: Keep = () => true): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const data = await getJson(fetchFn, `https://api.ashbyhq.com/posting-api/job-board/${board.token}?includeCompensation=true`);
  const jobs = (data.jobs as AshbyJob[])
    .filter((j) => j.isListed !== false && keep(j.title, j.department ?? ""))
    .map((j): NormalizedJob => {
      const html = cleanHtml(j.descriptionHtml ?? "");
      const text = htmlToText(html);
      const location = j.location?.trim() || "Unspecified";
      const pay = j.compensation?.summaryComponents?.find((c) => c.compensationType === "Salary" && c.currencyCode === "USD" && c.interval === "1 YEAR" && (c.minValue ?? 0) >= 20_000 && c.maxValue);
      const salary = pay ? { min: Math.round(pay.minValue!), max: Math.round(pay.maxValue!) } : salaryFromText(text);
      const intern = j.employmentType === "Intern" || /\bintern/i.test(j.title);
      return {
        externalId: j.id,
        title: j.title.trim(),
        location,
        remote: !!j.isRemote || j.workplaceType === "Remote" || isRemote(location, j.title),
        department: j.team ?? j.department ?? "",
        employmentType: intern ? "Internship" : j.employmentType === "Contract" ? "Contract" : j.employmentType === "PartTime" ? "Part-time" : "Full-time",
        level: levelFromTitle(j.title),
        category: categoryOf(j.title, j.department),
        salaryMin: salary?.min ?? null,
        salaryMax: salary?.max ?? null,
        postedAt: isoDay(j.publishedAt),
        applyUrl: j.applyUrl ?? j.jobUrl,
        descriptionHtml: html,
        descriptionText: text,
        skills: extractSkills(j.title, text),
      };
    });
  return { about: "", jobs };
}

type SrPosting = {
  id: string; name: string; releasedDate: string;
  location?: { fullLocation?: string; city?: string; country?: string; remote?: boolean };
  department?: { label?: string }; typeOfEmployment?: { label?: string }; function?: { label?: string };
};

/**
 * SmartRecruiters lists postings without their text, so each kept posting is fetched on its own.
 * Only US and remote postings are kept, to keep the request count small.
 */
export async function fetchSmartRecruiters(board: Board, fetchFn: Fetch, keep: Keep = () => true): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const base = `https://api.smartrecruiters.com/v1/companies/${board.token}/postings`;
  const list: SrPosting[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await getJson(fetchFn, `${base}?limit=100&offset=${offset}`);
    list.push(...(page.content as SrPosting[]));
    if (offset + 100 >= page.totalFound) break;
  }
  const wanted = list.filter((p) => (p.location?.country === "us" || p.location?.remote) && keep(p.name, p.department?.label ?? p.function?.label ?? ""));
  const jobs: NormalizedJob[] = [];
  for (const p of wanted) {
    const d = await getJson(fetchFn, `${base}/${p.id}`).catch(() => null);
    if (!d) continue;
    const s = d.jobAd?.sections ?? {};
    const html = cleanHtml([s.jobDescription, s.qualifications, s.additionalInformation]
      .filter((x) => x?.text).map((x) => `<h3>${he.escape(x.title ?? "")}</h3>${x.text}`).join(""));
    const text = htmlToText(html);
    const location = p.location?.fullLocation?.trim() || "Unspecified";
    const salary = salaryFromText(text);
    jobs.push({
      externalId: p.id,
      title: p.name.trim(),
      location,
      remote: !!p.location?.remote || isRemote(location, p.name),
      department: p.department?.label ?? p.function?.label ?? "",
      employmentType: /\bintern/i.test(p.name) ? "Internship" : p.typeOfEmployment?.label ?? "Full-time",
      level: levelFromTitle(p.name),
      category: categoryOf(p.name, p.department?.label),
      salaryMin: salary?.min ?? null,
      salaryMax: salary?.max ?? null,
      postedAt: isoDay(p.releasedDate),
      applyUrl: d.applyUrl ?? d.postingUrl ?? `https://jobs.smartrecruiters.com/${board.token}/${p.id}`,
      descriptionHtml: html,
      descriptionText: text,
      skills: extractSkills(p.name, text),
    });
  }
  return { about: "", jobs };
}
