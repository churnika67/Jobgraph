// Tiny GraphQL client: queries and mutations over fetch, subscriptions over Server-Sent Events.
const API_URL = import.meta.env.VITE_API_URL ?? "/graphql";

export type Status = "APPLIED" | "INTERVIEW" | "OFFER" | "REJECTED";
export const STATUSES: Status[] = ["APPLIED", "INTERVIEW", "OFFER", "REJECTED"];

export interface Job {
  id: string;
  title: string;
  location: string;
  remote: boolean;
  salaryMin: number;
  salaryMax: number;
  skills: string[];
  matchScore: number | null;
  myStatus: Status | null;
  company: { name: string };
}
export interface Application {
  id: string;
  status: Status;
  appliedAt: string;
  job: { id: string; title: string; company: { name: string } };
}

export class ApiError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

function headers(token: string | null, accept = "application/json") {
  const h: Record<string, string> = { "content-type": "application/json", accept };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

export async function gql<T>(query: string, variables: Record<string, unknown> = {}, token: string | null = null): Promise<T> {
  const res = await fetch(API_URL, { method: "POST", headers: headers(token), body: JSON.stringify({ query, variables }) });
  const body = await res.json();
  if (body.errors?.length) throw new ApiError(body.errors[0].message, body.errors[0].extensions?.code);
  return body.data as T;
}

/** Opens a GraphQL subscription over SSE. Returns a function that closes it. */
export function subscribe<T>(query: string, token: string, onData: (data: T) => void, onError?: (e: unknown) => void): () => void {
  const ctrl = new AbortController();
  (async () => {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: headers(token, "text/event-stream"),
      body: JSON.stringify({ query }),
      signal: ctrl.signal,
    });
    if (!res.body) throw new Error("No stream");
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
  })().catch((e) => {
    if (!ctrl.signal.aborted) onError?.(e);
  });
  return () => ctrl.abort();
}

export const JOB_FIELDS = `id title location remote salaryMin salaryMax skills matchScore myStatus company { name }`;
export const APP_FIELDS = `id status appliedAt job { id title company { name } }`;

export const Q = {
  login: `mutation($email:String!,$password:String!){ login(email:$email,password:$password){ token user { name skills } } }`,
  search: `query($q:String!,$after:String){ searchJobs(query:$q, first:10, after:$after){ parser filter { titleContains location remote minSalary skill } jobs { totalCount pageInfo { endCursor hasNextPage } edges { node { ${JOB_FIELDS} } } } } }`,
  myApps: `{ me { applications { ${APP_FIELDS} } } }`,
  apply: `mutation($id:ID!){ applyToJob(jobId:$id){ ${APP_FIELDS} } }`,
  move: `mutation($id:ID!,$s:ApplicationStatus!){ updateApplicationStatus(id:$id,status:$s){ ${APP_FIELDS} } }`,
  withdraw: `mutation($id:ID!){ withdrawApplication(id:$id) }`,
  live: `subscription { applicationUpdated { ${APP_FIELDS} } }`,
};

/** Status moves the API allows; the board only offers these. */
export const NEXT: Record<Status, Status[]> = {
  APPLIED: ["INTERVIEW", "REJECTED"],
  INTERVIEW: ["OFFER", "REJECTED"],
  OFFER: [],
  REJECTED: [],
};

export const money = (n: number) => `$${Math.round(n / 1000)}k`;
