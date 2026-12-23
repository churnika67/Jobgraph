import * as he from "he";
import type { Board } from "./sources.js";
import { categoryOf, cleanHtml, extractSkills, htmlToText, isRemote, isoDay, levelFromTitle, salaryFromText, type NormalizedJob } from "./normalize.js";

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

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

export async function fetchGreenhouse(board: Board, fetchFn: Fetch): Promise<{ about: string; jobs: NormalizedJob[] }> {
  const base = `https://boards-api.greenhouse.io/v1/boards/${board.token}`;
  const [info, list] = await Promise.all([
    getJson(fetchFn, base).catch(() => ({ content: "" })),
    getJson(fetchFn, `${base}/jobs?content=true&pay_transparency=true`),
  ]);
  const jobs = (list.jobs as GreenhouseJob[]).map((j): NormalizedJob => {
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
