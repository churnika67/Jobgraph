import type { DB } from "../db.js";

/**
 * Big employers that publish no public job feed, so their jobs can't be imported. A search that names
 * one links straight to that company's own careers search instead of returning nothing.
 */
export const ELSEWHERE: { name: string; aliases: string[]; url: (q: string) => string }[] = [
  { name: "Google", aliases: ["google", "alphabet"], url: (q) => `https://www.google.com/about/careers/applications/jobs/results?q=${q}` },
  { name: "Amazon", aliases: ["amazon", "aws", "amazon web services"], url: (q) => `https://www.amazon.jobs/en/search?base_query=${q}` },
  { name: "Microsoft", aliases: ["microsoft"], url: (q) => `https://jobs.careers.microsoft.com/global/en/search?q=${q}` },
  { name: "Apple", aliases: ["apple"], url: (q) => `https://jobs.apple.com/en-us/search?search=${q}` },
  { name: "Meta", aliases: ["meta", "facebook", "instagram", "whatsapp"], url: (q) => `https://www.metacareers.com/jobs?q=${q}` },
  { name: "Netflix", aliases: ["netflix"], url: (q) => `https://explore.jobs.netflix.net/careers?query=${q}` },
  { name: "NVIDIA", aliases: ["nvidia"], url: (q) => `https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite?q=${q}` },
  { name: "Salesforce", aliases: ["salesforce", "slack", "tableau"], url: (q) => `https://careers.salesforce.com/en/jobs/?search=${q}` },
  { name: "Adobe", aliases: ["adobe"], url: (q) => `https://careers.adobe.com/us/en/search-results?keywords=${q}` },
  { name: "IBM", aliases: ["ibm"], url: (q) => `https://www.ibm.com/careers/search?q=${q}` },
  { name: "Oracle", aliases: ["oracle"], url: (q) => `https://careers.oracle.com/jobs/#en/sites/jobsearch/requisitions?keyword=${q}` },
  { name: "Intel", aliases: ["intel"], url: () => "https://jobs.intel.com/" },
  { name: "Tesla", aliases: ["tesla"], url: (q) => `https://www.tesla.com/careers/search/?query=${q}` },
  { name: "Uber", aliases: ["uber"], url: (q) => `https://www.uber.com/us/en/careers/list/?query=${q}` },
  { name: "LinkedIn", aliases: ["linkedin"], url: () => "https://careers.linkedin.com/" },
  { name: "Spotify", aliases: ["spotify"], url: () => "https://www.lifeatspotify.com/jobs" },
  { name: "Shopify", aliases: ["shopify"], url: () => "https://www.shopify.com/careers" },
  { name: "Atlassian", aliases: ["atlassian"], url: () => "https://www.atlassian.com/company/careers/all-jobs" },
  { name: "Snap", aliases: ["snap", "snapchat"], url: () => "https://careers.snap.com/" },
  { name: "TikTok", aliases: ["tiktok", "bytedance"], url: (q) => `https://lifeattiktok.com/search?keyword=${q}` },
  { name: "Cisco", aliases: ["cisco"], url: () => "https://jobs.cisco.com/" },
  { name: "Qualcomm", aliases: ["qualcomm"], url: () => "https://careers.qualcomm.com/careers" },
  { name: "AMD", aliases: ["amd"], url: () => "https://careers.amd.com/careers-home/jobs" },
  { name: "Workday", aliases: ["workday"], url: () => "https://workday.wd5.myworkdayjobs.com/Workday" },
  { name: "ServiceNow", aliases: ["servicenow"], url: () => "https://careers.servicenow.com/jobs/" },
  { name: "Intuit", aliases: ["intuit", "turbotax", "quickbooks"], url: () => "https://jobs.intuit.com/" },
  { name: "PayPal", aliases: ["paypal", "venmo"], url: () => "https://careers.pypl.com/" },
  { name: "Walmart", aliases: ["walmart"], url: (q) => `https://careers.walmart.com/results?q=${q}` },
  { name: "JPMorgan Chase", aliases: ["jpmorgan", "jp morgan", "chase"], url: () => "https://careers.jpmorgan.com/" },
  { name: "Goldman Sachs", aliases: ["goldman", "goldman sachs"], url: () => "https://higher.gs.com/" },
  { name: "Capital One", aliases: ["capital one", "capitalone"], url: () => "https://www.capitalonecareers.com/" },
  { name: "Bloomberg", aliases: ["bloomberg"], url: () => "https://www.bloomberg.com/company/careers/" },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const wordRe = (phrase: string) => new RegExp(`(^| )${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`);

let cache: { at: number; list: { slug: string; name: string; keys: string[] }[] } | null = null;

async function companies(db: DB) {
  if (!cache || Date.now() - cache.at > 10 * 60_000) {
    const rows = await db.all<{ slug: string; name: string }>(
      "SELECT slug, name FROM companies WHERE EXISTS (SELECT 1 FROM jobs WHERE jobs.company_id = companies.id AND jobs.status = 'OPEN')");
    cache = {
      at: Date.now(),
      list: rows.map((r) => {
        const n = norm(r.name.replace(/\(demo\)/i, ""));
        // "DoorDash" also matches "door dash"; "Scale AI" also matches "scale ai" and "scaleai".
        return { slug: r.slug, name: r.name, keys: [...new Set([n, n.replace(/ /g, ""), norm(r.name.replace(/([a-z])([A-Z])/g, "$1 $2"))])].filter((k) => k.length >= 2) };
      }),
    };
  }
  return cache.list;
}

export function forgetCompanies() { cache = null; }

export type CompanyMatch = { slug: string | null; name: string; rest: string; elsewhere: { name: string; url: string } | null };

/**
 * Finds a company named in a search ("doordash data engineer"), so the search goes straight to that
 * company's jobs. Returns the rest of the query for the other filters. Longest name wins.
 */
export async function findCompany(db: DB, query: string): Promise<CompanyMatch | null> {
  const q = norm(query);
  if (!q) return null;
  let best: { slug: string | null; name: string; key: string; elsewhere: (typeof ELSEWHERE)[number] | null } | null = null;
  for (const c of await companies(db))
    for (const k of c.keys) if (wordRe(k).test(q) && (!best || k.length > best.key.length)) best = { slug: c.slug, name: c.name, key: k, elsewhere: null };
  for (const e of ELSEWHERE)
    for (const k of e.aliases) if (wordRe(k).test(q) && (!best || k.length > best.key.length)) best = { slug: null, name: e.name, key: k, elsewhere: e };
  if (!best) return null;
  const rest = q.replace(wordRe(best.key), " ").replace(/\b(jobs?|roles?|careers?|at|positions?|openings?|hiring)\b/g, " ").replace(/\s+/g, " ").trim();
  return {
    slug: best.slug,
    name: best.name,
    rest,
    elsewhere: best.elsewhere ? { name: best.elsewhere.name, url: best.elsewhere.url(encodeURIComponent(rest)) } : null,
  };
}
