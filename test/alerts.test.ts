import { describe, expect, it } from "vitest";
import { checkSavedSearches } from "../src/alerts.js";
import { importJobs } from "../src/ingest/run.js";
import { FIXTURE_BOARDS, fixtureFetch, fixtureState } from "./fixtures.js";
import { code, setup } from "./helpers.js";

const SAVE = `mutation($q: String!, $e: Boolean) { saveSearch(query: $q, eligibleOnly: $e) { id query eligibleOnly matches newThisWeek } }`;

describe("saved searches and alerts", () => {
  it("saves a search, counts its matches, and alerts once when new matching jobs are imported", async () => {
    const { db, gql, candidate } = await setup();
    const token = await candidate();
    const saved = await gql(SAVE, { q: "  data   engineer " }, token);
    expect(saved.errors).toBeUndefined();
    expect(saved.data.saveSearch).toMatchObject({ query: "data engineer", eligibleOnly: false });
    const before = saved.data.saveSearch.matches;
    expect(before).toBeGreaterThan(0);

    // Saving the same search again returns the one already saved.
    const again = await gql(SAVE, { q: "Data Engineer" }, token);
    expect(again.data.saveSearch.id).toBe(saved.data.saveSearch.id);

    // Nothing new yet: no alert.
    expect(await checkSavedSearches(db)).toEqual({ searches: 1, notified: 0 });

    // Acme posts 10 more jobs; one of them (job 62) is a Data Engineer role.
    const state = fixtureState();
    state.jobs.acme = 70;
    await importJobs(db, { boards: FIXTURE_BOARDS, fetchFn: fixtureFetch(state) });
    const published: number[] = [];
    expect(await checkSavedSearches(db, (userId) => published.push(userId))).toEqual({ searches: 1, notified: 1 });
    expect(published).toHaveLength(1);

    const n = await gql(`{ notifications { kind message job { title company { name } } } }`, {}, token);
    expect(n.data.notifications[0]).toMatchObject({ kind: "SAVED_SEARCH", job: { title: "Data Engineer", company: { name: "Acme" } } });
    expect(n.data.notifications[0].message).toBe('New job for "data engineer": Data Engineer at Acme.');

    // The same jobs never alert twice.
    expect(await checkSavedSearches(db)).toEqual({ searches: 1, notified: 0 });

    const list = await gql(`{ me { savedSearches { query matches newThisWeek } } }`, {}, token);
    expect(list.data.me.savedSearches).toHaveLength(1);
    expect(list.data.me.savedSearches[0].matches).toBe(before + 1);
  });

  it("only alerts about jobs the person can get when asked to", async () => {
    const { db, gql, candidate } = await setup();
    const token = await candidate();
    await gql(`mutation { updateProfile(input: { workAuthorization: STUDENT_VISA, graduation: "2026-12", yearsExperience: 1 }) { id } }`, {}, token);
    const all = await gql(SAVE, { q: "acme data engineer", e: false }, token);
    const mine = await gql(SAVE, { q: "acme data engineer", e: true }, token);
    expect(mine.data.saveSearch.id).not.toBe(all.data.saveSearch.id);
    expect(mine.data.saveSearch.matches).toBeLessThan(all.data.saveSearch.matches);
    expect(await checkSavedSearches(db)).toEqual({ searches: 2, notified: 0 });
  });

  it("keeps saved searches private and limited", async () => {
    const { gql, candidate, signUp } = await setup();
    const token = await candidate();
    expect(code(await gql(SAVE, { q: "data engineer" }))).toBe("UNAUTHENTICATED");
    expect(code(await gql(SAVE, { q: "x" }, token))).toBe("BAD_USER_INPUT");
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push((await gql(SAVE, { q: `python jobs ${i}` }, token)).data.saveSearch.id);
    const full = await gql(SAVE, { q: "one too many" }, token);
    expect(code(full)).toBe("BAD_USER_INPUT");
    expect(full.errors![0].message).toMatch(/up to 10/);

    // Someone else can't delete it.
    const other = await signUp({ name: "Other", email: "other@example.com", role: "CANDIDATE" });
    const del = `mutation($id: ID!) { deleteSavedSearch(id: $id) }`;
    expect((await gql(del, { id: ids[0] }, other.token)).data.deleteSavedSearch).toBe(false);
    expect((await gql(del, { id: ids[0] }, token)).data.deleteSavedSearch).toBe(true);
    expect((await gql(`{ me { savedSearches { id } } }`, {}, other.token)).data.me.savedSearches).toEqual([]);
  });
});
