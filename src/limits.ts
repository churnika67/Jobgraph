import { GraphQLError, Kind, type DocumentNode, type SelectionSetNode, type FragmentDefinitionNode } from "graphql";

/** Sliding-window limiter: at most `max` actions per key (a user id, or an email for sign-in) in `windowMs`. In-memory, so per process. */
export class RateLimiter {
  private hits = new Map<string | number, number[]>();
  constructor(private max = 30, private windowMs = 60_000, private now = () => Date.now()) {}
  take(userId: string | number): boolean {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.some((x) => t - x < this.windowMs)) this.hits.delete(k);
    const recent = (this.hits.get(userId) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(userId, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(userId, recent);
    return true;
  }
}

/**
 * Estimates how many objects a query can return before running it. A list field with `first: N`
 * multiplies the cost of everything under it, so `companies { jobs(first: 50) { ... } }` is
 * expensive even though it is short. Unpaged lists (like `companies`) count as 20.
 */
export function queryCost(doc: DocumentNode, variables: Record<string, unknown> = {}): number {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const d of doc.definitions) if (d.kind === Kind.FRAGMENT_DEFINITION) fragments.set(d.name.value, d);
  const LIST_FIELDS = new Set(["companies", "applications", "savedJobs", "myJobs", "applicants"]);

  function firstArg(field: any): number | null {
    const arg = field.arguments?.find((a: any) => a.name.value === "first");
    if (!arg) return null;
    if (arg.value.kind === Kind.INT) return Number(arg.value.value);
    if (arg.value.kind === Kind.VARIABLE) return Number(variables[arg.value.name.value] ?? 10);
    return 10;
  }

  function walk(set: SelectionSetNode | undefined, multiplier: number, parent = ""): number {
    if (!set) return 0;
    let total = 0;
    for (const sel of set.selections) {
      if (sel.kind === Kind.FIELD) {
        const name = sel.name.value;
        // searchJobs(first: N) already applied N; its inner `jobs` is the same page, not another list.
        const isConnection = (name === "jobs" && parent !== "searchJobs") || name === "searchJobs" || name === "notifications";
        const childMult = isConnection ? multiplier * (firstArg(sel) ?? 10) : LIST_FIELDS.has(name) ? multiplier * 20 : multiplier;
        total += multiplier + walk(sel.selectionSet, childMult, name);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        total += walk(sel.selectionSet, multiplier, parent);
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        total += walk(fragments.get(sel.name.value)?.selectionSet, multiplier, parent);
      }
    }
    return total;
  }

  let cost = 0;
  for (const d of doc.definitions) if (d.kind === Kind.OPERATION_DEFINITION) cost += walk(d.selectionSet, 1);
  return cost;
}

export const costError = (cost: number, max: number) =>
  new GraphQLError(`Query cost ${cost} exceeds the limit of ${max}. Ask for fewer items per page.`, {
    extensions: { code: "QUERY_TOO_EXPENSIVE", cost, maxCost: max },
  });
