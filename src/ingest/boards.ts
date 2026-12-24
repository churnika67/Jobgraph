import * as he from "he";
import type { Board } from "./sources.js";
import { categoryOf, cleanHtml, extractSkills, htmlToText, isRemote, isoDay, levelFromTitle, salaryFromText, type NormalizedJob } from "./normalize.js";

export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
/** Decides which postings to keep, by title and department. */
export type Keep = (title: string, department: string) => boolean;

async function getJson(fetchFn: Fetch, url: string, init?: Parameters<Fetch>[1]) {
  const res = await fetchFn(url, init);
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

type AmazonJob = {
  id_icims: string; title: string; job_path: string; posted_date: string; normalized_location?: string; location?: string;
  country_code?: string; job_category?: string; job_schedule_type?: string; description?: string;
  basic_qualifications?: string; preferred_qualifications?: string;
};

/** Amazon's technical job families on amazon.jobs. */
const AMAZON_CATEGORIES = ["software-development", "machine-learning-science", "data-science", "research-science",
  "business-intelligence", "database-administration", "solutions-architect", "systems-quality-security-engineering",
  "hardware-development", "it-support-engineering"];

/** amazon.jobs: Amazon's own public job search, which returns full job text. US jobs in technical families only. */
export async function fetchAmazon(board: Board, fetchFn: Fetch, keep: Keep = () => true, max = 1500): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const cats = AMAZON_CATEGORIES.map((c) => `category%5B%5D=${c}`).join("&");
  const list: AmazonJob[] = [];
  for (let offset = 0; offset < max; offset += 100) {
    const page = await getJson(fetchFn, `https://www.amazon.jobs/en/search.json?result_limit=100&offset=${offset}&country=USA&sort=recent&${cats}`);
    list.push(...(page.jobs as AmazonJob[]));
    if (offset + 100 >= page.hits || !page.jobs.length) break;
  }
  const seen = new Set<string>();
  const jobs = list.filter((j) => !seen.has(j.id_icims) && seen.add(j.id_icims) && keep(j.title, j.job_category ?? "")).map((j): NormalizedJob => {
    const section = (t: string, h?: string) => (h ? `<h3>${t}</h3><p>${h}</p>` : "");
    const html = cleanHtml(section("About the role", j.description) + section("Basic qualifications", j.basic_qualifications)
      + section("Preferred qualifications", j.preferred_qualifications));
    const text = htmlToText(html);
    const location = j.normalized_location?.trim() || j.location?.trim() || "Unspecified";
    const salary = salaryFromText(text);
    return {
      externalId: j.id_icims,
      title: j.title.trim(),
      location,
      remote: isRemote(location, j.title),
      department: j.job_category ?? "",
      employmentType: /\bintern/i.test(j.title) ? "Internship" : j.job_schedule_type === "part-time" ? "Part-time" : "Full-time",
      level: levelFromTitle(j.title),
      category: categoryOf(j.title, j.job_category),
      salaryMin: salary?.min ?? null,
      salaryMax: salary?.max ?? null,
      postedAt: isoDay(Date.parse(j.posted_date) || Date.now()),
      applyUrl: `https://www.amazon.jobs${j.job_path}`,
      descriptionHtml: html,
      descriptionText: text,
      skills: extractSkills(j.title, text),
    };
  });
  return { about: "", jobs };
}

type WorkdayPosting = { title: string; externalPath: string; locationsText?: string; postedOn?: string };

/**
 * Workday career sites (many large employers). The token is "tenant|wdN|site", from the site's address:
 * https://<tenant>.<wdN>.myworkdayjobs.com/<site>. The list has titles only, so each kept job is fetched
 * on its own, and only US jobs are kept.
 */
export async function fetchWorkday(board: Board, fetchFn: Fetch, keep: Keep = () => true, max = 1000): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const [tenant, wd, site] = board.token.split("|");
  const host = `https://${tenant}.${wd}.myworkdayjobs.com`;
  const api = `${host}/wday/cxs/${tenant}/${site}`;
  const headers = { "content-type": "application/json", accept: "application/json" };
  const list: WorkdayPosting[] = [];
  for (let offset = 0; offset < max; offset += 20) {
    const page = await getJson(fetchFn, `${api}/jobs`, { method: "POST", headers, body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText: "" }) });
    list.push(...(page.jobPostings as WorkdayPosting[]));
    // Workday reports the total on the first page only.
    if (!page.jobPostings.length || (offset === 0 && page.total <= 20)) break;
  }
  const wanted = list.filter((p) => keep(p.title, ""));
  const details = await pool(wanted, 4, (p) => getJson(fetchFn, `${api}${p.externalPath}`, { headers: { accept: "application/json" } }).catch(() => null));
  const jobs: NormalizedJob[] = [];
  for (const d of details) {
    const j = d?.jobPostingInfo;
    if (!j) continue;
    const country = j.jobRequisitionLocation?.country?.alpha2Code ?? "";
    const location = (j.location ?? "Unspecified").trim();
    const remote = /remote/i.test(j.remoteType ?? "") || isRemote(location, j.title);
    if (country !== "US" && !(remote && /united states|\bUS\b|USA/i.test(location))) continue;
    const html = cleanHtml(j.jobDescription ?? "");
    const text = htmlToText(html);
    const salary = salaryFromText(text);
    jobs.push({
      externalId: j.jobReqId ?? j.id,
      title: j.title.trim(),
      location,
      remote,
      department: "",
      employmentType: /\bintern/i.test(j.title) ? "Internship" : /part/i.test(j.timeType ?? "") ? "Part-time" : "Full-time",
      level: levelFromTitle(j.title),
      category: categoryOf(j.title),
      salaryMin: salary?.min ?? null,
      salaryMax: salary?.max ?? null,
      postedAt: isoDay(j.startDate ? Date.parse(j.startDate) : Date.now()),
      applyUrl: j.externalUrl ?? `${host}/${site}${j.externalPath ?? ""}`,
      descriptionHtml: html,
      descriptionText: text,
      skills: extractSkills(j.title, text),
    });
  }
  return { about: "", jobs };
}

type AdzunaJob = {
  id: string; title: string; description: string; created: string; redirect_url: string;
  company?: { display_name?: string }; location?: { display_name?: string };
  salary_min?: number; salary_max?: number; salary_is_predicted?: string | number; contract_time?: string; category?: { label?: string };
};

/**
 * Adzuna's job search API, for big employers that publish no job feed of their own (Google, Microsoft,
 * Apple, Meta...). Adzuna licenses listings from across the web and shows the first part of each posting,
 * so these jobs say so. Needs a free key: ADZUNA_APP_ID and ADZUNA_APP_KEY. The board token is
 * "adzuna:<company name>"; only postings whose company is that company are kept.
 */
export async function fetchAdzuna(board: Board, fetchFn: Fetch, keep: Keep = () => true, pages = 3, pauseMs = 2500): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const id = process.env.ADZUNA_APP_ID, key = process.env.ADZUNA_APP_KEY;
  if (!id || !key) throw new Error("ADZUNA_APP_ID and ADZUNA_APP_KEY are not set");
  const company = board.token.replace(/^adzuna:/, "");
  // "Google" and "Google LLC" are Google; "Googly Staffing" and, for Meta, "Metal Works" are not.
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const want = words(company);
  const ours = (j: AdzunaJob) => words(j.company?.display_name ?? "").startsWith(want);
  const list: AdzunaJob[] = [];
  for (let page = 1; page <= pages; page++) {
    // The free plan allows 25 requests a minute.
    await new Promise((r) => setTimeout(r, pauseMs));
    const q = new URLSearchParams({ app_id: id, app_key: key, results_per_page: "50", company, category: "it-jobs", "content-type": "application/json" });
    const data = await getJson(fetchFn, `https://api.adzuna.com/v1/api/jobs/us/search/${page}?${q}`);
    const results = (data.results ?? []) as AdzunaJob[];
    list.push(...results.filter(ours));
    if (results.length < 50) break;
  }
  const seen = new Set<string>();
  const jobs = list.filter((j) => !seen.has(j.id) && seen.add(j.id) && keep(j.title, j.category?.label ?? "")).map((j): NormalizedJob => {
    const text = he.decode(j.description ?? "").replace(/\s+/g, " ").trim();
    const html = cleanHtml(`<p>${he.escape(text)}</p><p><em>Adzuna shows the first part of this posting. Read the rest on ${he.escape(board.name)}'s site.</em></p>`);
    const location = j.location?.display_name?.trim() || "United States";
    // Adzuna estimates salaries it wasn't given; only stated ones are shown.
    const stated = String(j.salary_is_predicted ?? "0") === "0" && (j.salary_min ?? 0) >= 20_000;
    return {
      externalId: j.id,
      title: he.decode(j.title).trim(),
      location,
      remote: isRemote(location, j.title, text),
      department: j.category?.label ?? "",
      employmentType: /\bintern/i.test(j.title) ? "Internship" : j.contract_time === "part_time" ? "Part-time" : "Full-time",
      level: levelFromTitle(j.title),
      category: categoryOf(j.title),
      salaryMin: stated ? Math.round(j.salary_min!) : null,
      salaryMax: stated && j.salary_max ? Math.round(j.salary_max) : null,
      postedAt: isoDay(Date.parse(j.created) || Date.now()),
      applyUrl: j.redirect_url,
      descriptionHtml: html,
      descriptionText: htmlToText(html),
      skills: extractSkills(j.title, text),
    };
  });
  return { about: "", jobs };
}
