// Small GraphQL client: queries and mutations over fetch, file uploads with the GraphQL multipart
// spec, and subscriptions over Server-Sent Events.
export const API_URL: string = import.meta.env.VITE_API_URL ?? "/graphql";
const API_ORIGIN = API_URL.startsWith("http") ? new URL(API_URL).origin : "";

export type Role = "CANDIDATE" | "EMPLOYER";
export type Level = "INTERN" | "ENTRY" | "MID" | "SENIOR" | "MANAGER";
export type Category = "ENGINEERING" | "DATA_AI" | "PRODUCT" | "DESIGN" | "SALES_MARKETING" | "OPERATIONS" | "OTHER";
export type WorkAuthorization = "US_CITIZEN" | "PERMANENT_RESIDENT" | "AUTHORIZED" | "STUDENT_VISA" | "NEEDS_SPONSORSHIP";
export type Verdict = "ELIGIBLE" | "CHECK" | "NOT_ELIGIBLE" | "NEEDS_PROFILE";
export type Outcome = "PASS" | "WARN" | "FAIL" | "UNKNOWN";
export type FreshnessLevel = "NEW" | "ACTIVE" | "LONG_OPEN" | "STALE" | "EVERGREEN";
export interface Freshness { level: FreshnessLevel; label: string; detail?: string; daysOpen?: number; lastCheckedAt?: string | null; reposts?: number; quote?: string | null }
export interface FamilySponsorship { category: Category; filings: number; entryLevel: number; medianWage?: number | null }
export interface JobSponsorship { similar: FamilySponsorship; filings?: number; entryLevel?: number; fiscalYear?: number; employerNames?: string[]; summary?: string }
export interface CompanySponsorship { fiscalYear: number; filings: number; entryLevel: number; topTitles: string[]; employerNames: string[]; families: FamilySponsorship[] }
export interface JobFit { top: number; percentile: number; label: string; reason?: string | null }
export interface Requirement { kind: string; label: string; quote?: string }
export interface Eligibility { verdict: Verdict; summary: string; checks?: { kind: string; outcome: Outcome; message: string; quote: string }[] }
export type Status = "APPLIED" | "INTERVIEW" | "OFFER" | "REJECTED";
export const STATUSES: Status[] = ["APPLIED", "INTERVIEW", "OFFER", "REJECTED"];

export interface Company { id: string; name: string; slug: string; website?: string | null; about?: string; source?: string; openJobs?: number }
export interface JobSummary {
  id: string; title: string; location: string; remote: boolean; level: Level; category: Category; salaryMin: number | null;
  salaryMax: number | null; postedAt: string; easyApply: boolean; saved: boolean; matchScore: number | null; fit?: JobFit | null;
  company: Company; myApplication: { id: string; status: Status; kind: string } | null;
  requirements: Requirement[]; eligibility: Eligibility | null; freshness: Freshness; sponsorship: JobSponsorship;
}
export interface Job extends JobSummary {
  department: string; employmentType: string; applyUrl: string | null; description: string; skills: string[];
  missingSkills: string[]; applicationCount: number; status: "OPEN" | "CLOSED";
}
export interface Application {
  id: string; status: Status; kind: "EASY_APPLY" | "TRACKED"; notes: string; appliedAt: string; updatedAt: string;
  job: { id: string; title: string; location: string; company: { name: string; slug: string } };
}
export interface Me {
  id: string; name: string; email: string; role: Role; headline: string; location: string; skills: string[];
  company: Company | null; resume: { filename: string; updatedAt: string; skills: string[]; downloadPath: string } | null;
  unreadNotifications: number;
  workAuthorization: WorkAuthorization | null; graduation: string | null; yearsExperience: number | null; hasClearance: boolean;
}
export interface Notification { id: string; kind: string; message: string; createdAt: string; read: boolean; job: { id: string } | null }

export class ApiError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

const auth = (token: string | null): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});

async function handle<T>(res: Response): Promise<T> {
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(res.status >= 500 ? "The server is waking up or unavailable. Try again in a moment." : `Request failed (${res.status}).`);
  }
  if (body.errors?.length) throw new ApiError(body.errors[0].message, body.errors[0].extensions?.code);
  return body.data as T;
}

export async function gql<T>(query: string, variables: Record<string, unknown> = {}, token: string | null = null): Promise<T> {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...auth(token) },
    body: JSON.stringify({ query, variables }),
  });
  return handle<T>(res);
}

/** Uploads one file as a GraphQL variable named "file". */
export async function upload<T>(query: string, file: File, token: string): Promise<T> {
  const form = new FormData();
  form.append("operations", JSON.stringify({ query, variables: { file: null } }));
  form.append("map", JSON.stringify({ 0: ["variables.file"] }));
  form.append("0", file);
  const res = await fetch(API_URL, { method: "POST", headers: auth(token), body: form });
  return handle<T>(res);
}

/** Opens a resume in a new tab. The file needs the Bearer token, so it is fetched first. */
export async function openResume(path: string, token: string) {
  const win = window.open("", "_blank");
  const res = await fetch(`${API_ORIGIN}${path}`, { headers: auth(token) });
  if (!res.ok) {
    win?.close();
    throw new ApiError(await res.text());
  }
  const url = URL.createObjectURL(await res.blob());
  if (win) win.location.href = url;
  else window.location.href = url;
}

/** Opens a GraphQL subscription over SSE and calls onData for each event. Returns a function that closes it. */
export function subscribe<T>(query: string, token: string, onData: (data: T) => void, onState?: (live: boolean) => void): () => void {
  const ctrl = new AbortController();
  let retry = 1000;
  const run = async () => {
    while (!ctrl.signal.aborted) {
      try {
        const res = await fetch(API_URL, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream", ...auth(token) },
          body: JSON.stringify({ query }),
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) throw new Error("stream failed");
        onState?.(true);
        retry = 1000;
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const event = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = event.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
            if (!data) continue;
            const msg = JSON.parse(data);
            if (msg.data) onData(msg.data as T);
          }
        }
      } catch {
        if (ctrl.signal.aborted) return;
      }
      onState?.(false);
      // Reconnect with backoff, for example after the free server sleeps and wakes.
      await new Promise((r) => setTimeout(r, retry));
      retry = Math.min(retry * 2, 30_000);
    }
  };
  run();
  return () => ctrl.abort();
}

// ---- Queries ----

const SUMMARY = `id title location remote level category salaryMin salaryMax postedAt easyApply saved matchScore fit { top percentile label reason }
  company { id name slug } myApplication { id status kind } requirements { kind label } eligibility { verdict summary } freshness { level label } sponsorship { similar { category filings entryLevel } }`;
export const JOB_FIELDS = `${SUMMARY} department employmentType applyUrl description skills missingSkills applicationCount status
  requirements { kind label quote } eligibility { verdict summary checks { kind outcome message quote } }
  freshness { level label detail daysOpen lastCheckedAt reposts quote }
  sponsorship { fiscalYear filings entryLevel employerNames summary similar { category filings entryLevel medianWage } }
  company { id name slug website about source openJobs }`;
const APP = `id status kind notes appliedAt updatedAt job { id title location company { name slug } }`;
const ME = `id name email role headline location skills company { id name slug } resume { filename updatedAt skills downloadPath } unreadNotifications
  workAuthorization graduation yearsExperience hasClearance`;

export const Q = {
  me: `{ me { ${ME} } }`,
  stats: `{ stats { openJobs companies lastImportAt } }`,
  authConfig: `{ authConfig { googleClientId } }`,
  googleSignIn: `mutation($c:String!){ googleSignIn(credential:$c){ token newAccount } }`,
  login: `mutation($email:String!,$password:String!){ login(email:$email,password:$password){ token } }`,
  signUp: `mutation($input:SignUpInput!){ signUp(input:$input){ token } }`,
  search: `query($q:String!,$filter:JobFilter,$sort:JobSort,$after:String){ searchJobs(query:$q, filter:$filter, sort:$sort, first:20, after:$after){
    parser filter { keywords titleContains location remote minSalary skill levels company { name slug } } elsewhere { name url } lookupName
    jobs { totalCount pageInfo { endCursor hasNextPage } edges { node { ${SUMMARY} } } } } }`,
  job: `query($id:ID!){ job(id:$id){ ${JOB_FIELDS} } }`,
  lookup: `mutation($q:String!){ lookupCompany(query:$q){ status jobs company { name slug } } }`,
  company: `query($slug:String!,$after:String){ company(slug:$slug){ id name slug website about source openJobs
    sponsorship { fiscalYear filings entryLevel topTitles employerNames families { category filings entryLevel medianWage } }
    jobs(first:20, after:$after){ totalCount pageInfo { endCursor hasNextPage } edges { node { ${SUMMARY} } } } } }`,
  companies: `{ companies { id name slug openJobs source } }`,
  save: `mutation($id:ID!){ saveJob(jobId:$id){ id saved } }`,
  unsave: `mutation($id:ID!){ unsaveJob(jobId:$id){ id saved } }`,
  apply: `mutation($id:ID!,$notes:String){ applyToJob(jobId:$id, notes:$notes){ ${APP} } }`,
  track: `mutation($id:ID!){ trackApplication(jobId:$id){ ${APP} } }`,
  move: `mutation($id:ID!,$s:ApplicationStatus!){ updateApplicationStatus(id:$id,status:$s){ ${APP} } }`,
  withdraw: `mutation($id:ID!){ withdrawApplication(id:$id) }`,
  myApps: `{ me { applications { ${APP} } } }`,
  saved: `{ me { savedJobs { ${SUMMARY} } } }`,
  updateProfile: `mutation($input:ProfileInput!){ updateProfile(input:$input){ ${ME} } }`,
  uploadResume: `mutation($file:File!){ uploadResume(file:$file){ ${ME} } }`,
  deleteResume: `mutation { deleteResume { ${ME} } }`,
  notifications: `{ notifications(first: 20) { id kind message createdAt read job { id } } }`,
  markRead: `mutation { markNotificationsRead }`,
  saveSearch: `mutation($q:String!,$e:Boolean){ saveSearch(query:$q, eligibleOnly:$e){ id query eligibleOnly matches newThisWeek } }`,
  deleteSearch: `mutation($id:ID!){ deleteSavedSearch(id:$id) }`,
  savedSearches: `{ me { savedSearches { id query eligibleOnly matches newThisWeek createdAt } } }`,
  liveNotifications: `subscription { notificationAdded { id kind message createdAt read job { id } } }`,
  liveApps: `subscription { applicationUpdated { ${APP} } }`,
  myJobs: `{ myJobs { id title location remote level status postedAt applicationCount salaryMin salaryMax } }`,
  postJob: `mutation($input:JobInput!){ postJob(input:$input){ id } }`,
  closeJob: `mutation($id:ID!){ closeJob(id:$id){ id status } }`,
  applicants: `query($id:ID!){ job(id:$id){ id title location status applicationCount } applicants(jobId:$id){ id status notes appliedAt
    candidate { id name email headline location skills hasResume resumeText } } }`,
};

export interface SavedSearch { id: string; query: string; eligibleOnly: boolean; matches: number; newThisWeek: number; createdAt?: string }

/** Moves an application may make. The API enforces the same rules. */
export const NEXT: Record<Status, Status[]> = { APPLIED: ["INTERVIEW", "REJECTED"], INTERVIEW: ["OFFER", "REJECTED"], OFFER: [], REJECTED: [] };

export const LEVEL_LABEL: Record<Level, string> = { INTERN: "Internship", ENTRY: "Entry level", MID: "Mid level", SENIOR: "Senior", MANAGER: "Manager" };
export const CATEGORY_LABEL: Record<Category, string> = {
  ENGINEERING: "Software engineering", DATA_AI: "Data & AI", PRODUCT: "Product", DESIGN: "Design",
  SALES_MARKETING: "Sales & marketing", OPERATIONS: "Operations", OTHER: "Other",
};
export const WORK_AUTH_LABEL: Record<WorkAuthorization, string> = {
  US_CITIZEN: "US citizen",
  PERMANENT_RESIDENT: "Green card holder",
  AUTHORIZED: "Authorized to work, no sponsorship needed (for example an EAD)",
  STUDENT_VISA: "F-1 student (CPT or OPT now, H-1B later)",
  NEEDS_SPONSORSHIP: "Need visa sponsorship to work",
};
export const VERDICT_LABEL: Record<Verdict, string> = {
  ELIGIBLE: "You can apply", CHECK: "Worth checking", NOT_ELIGIBLE: "Not eligible", NEEDS_PROFILE: "Complete your profile",
};
export const STATUS_LABEL: Record<Status, string> = { APPLIED: "Applied", INTERVIEW: "Interview", OFFER: "Offer", REJECTED: "Rejected" };

export const money = (n: number) => (n >= 1000 ? `$${Math.round(n / 1000)}K` : `$${n}`);
export const salary = (j: { salaryMin: number | null; salaryMax: number | null }) =>
  j.salaryMin && j.salaryMax ? (j.salaryMin === j.salaryMax ? `${money(j.salaryMin)}/yr` : `${money(j.salaryMin)}–${money(j.salaryMax)}/yr`)
  : j.salaryMax ? `Up to ${money(j.salaryMax)}/yr` : null;

export function ago(date: string): string {
  const d = new Date(date.length === 10 ? `${date}T12:00:00` : date);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days <= 0) {
    const mins = Math.floor((Date.now() - d.getTime()) / 60_000);
    if (date.length > 10 && mins < 60) return mins <= 1 ? "just now" : `${mins} minutes ago`;
    if (date.length > 10 && mins < 1440) return `${Math.floor(mins / 60)} hours ago`;
    return "today";
  }
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? "1 month ago" : `${months} months ago`;
}
