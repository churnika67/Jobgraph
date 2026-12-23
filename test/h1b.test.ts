import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { h1bKey, linkCompanies, loadH1b, mergeSponsorship } from "../src/h1b.js";
import { setup } from "./helpers.js";

const fam = (n: number, entry: number, medianWage: number | null = 150000) => ({ n, entry, medianWage });
/** A tiny employer file in the same shape scripts/h1b/build.py writes. */
function dataFile() {
  const rows = [
    { key: "ACME", name: "Acme, Inc.", fy: 2026, filings: 40, entry: 12, titles: ["Software Engineer"], families: { ENGINEERING: fam(30, 10), DATA_AI: fam(4, 2), SALES_MARKETING: fam(6, 0) } },
    { key: "ACME LABS", name: "Acme Labs LLC", fy: 2026, filings: 5, entry: 1, titles: ["Data Scientist"], families: { DATA_AI: fam(5, 1, 170000) } },
    { key: "GLOBEX", name: "Globex Corporation", fy: 2026, filings: 2, entry: 0, titles: ["Account Executive"], families: { SALES_MARKETING: fam(2, 0) } },
  ];
  const dir = mkdtempSync(join(tmpdir(), "h1b-"));
  const file = join(dir, "h1b.jsonl.gz");
  writeFileSync(file, gzipSync(rows.map((r) => JSON.stringify(r)).join("\n")));
  return file;
}

describe("H-1B sponsorship data", () => {
  it("normalizes legal employer names", () => {
    expect(h1bKey("Stripe, Inc.")).toBe("STRIPE");
    expect(h1bKey("STRIPE, LLC")).toBe("STRIPE");
    expect(h1bKey("Palantir Technologies Inc.")).toBe("PALANTIR TECHNOLOGIES");
    expect(h1bKey("AT&amp;T Services, Inc.")).toBe("AT&T SERVICES");
  });

  it("sums a company's legal entities", () => {
    const s = mergeSponsorship([
      { name: "Acme, Inc.", filings: 40, entry: 12, titles: ["Software Engineer"], families: { DATA_AI: fam(4, 2, 140000) } },
      { name: "Acme Labs LLC", filings: 5, entry: 1, titles: ["Data Scientist"], families: { DATA_AI: fam(5, 1, 170000) } },
    ]);
    expect(s).toMatchObject({ filings: 45, entryLevel: 13, employerNames: ["Acme, Inc.", "Acme Labs LLC"], topTitles: ["Software Engineer"] });
    expect(s.families[0]).toEqual({ category: "DATA_AI", filings: 9, entryLevel: 3, medianWage: 170000 });
  });

  it("shows each job's sponsorship record for its kind of role, and filters to sponsors", async () => {
    const { db, gql } = await setup();
    expect(await loadH1b(db, dataFile())).toBe(3);
    expect(await loadH1b(db, dataFile())).toBe(0); // already loaded for this year
    await db.run("UPDATE companies SET h1b_keys = NULL WHERE slug = 'globex'");
    await linkCompanies(db); // globex gets its key from its name
    await db.run("UPDATE companies SET h1b_keys = ARRAY['ACME', 'ACME LABS'] WHERE slug = 'acme'"); // two legal names

    const company = await gql(`{ company(slug: "acme") { sponsorship { filings entryLevel employerNames families { category filings } } } }`);
    expect(company.data.company.sponsorship).toMatchObject({ filings: 45, entryLevel: 13, employerNames: ["Acme, Inc.", "Acme Labs LLC"] });

    const jobs = await gql(`{ jobs(first: 50, filter: { company: "acme" }) { edges { node { category sponsorship { similar { filings entryLevel } summary } } } } }`);
    const eng = jobs.data.jobs.edges.find((e: any) => e.node.category === "ENGINEERING").node.sponsorship;
    expect(eng.similar).toEqual({ filings: 30, entryLevel: 10 });
    expect(eng.summary).toBe("Filed 30 H-1B applications for engineering roles in FY2026 (Oct 2025 to Sep 2026), 10 at the entry wage level.");

    const globex = await gql(`{ jobs(first: 1, filter: { company: "globex" }) { edges { node { sponsorship { summary } } } } }`);
    expect(globex.data.jobs.edges[0].node.sponsorship.summary).toMatch(/^Filed 2 H-1B applications .* but none for/);
    const initech = await gql(`{ jobs(first: 1, filter: { company: "initech" }) { edges { node { sponsorship { filings summary } } } } }`);
    expect(initech.data.jobs.edges[0].node.sponsorship).toMatchObject({ filings: 0, summary: expect.stringMatching(/^No H-1B filings found/) });

    const count = async (f: object) => (await gql(`query($f: JobFilter) { jobs(first: 1, filter: $f) { totalCount } }`, { f })).data.jobs.totalCount;
    const sponsored = await count({ sponsorsH1b: true });
    const acmeEngData = await count({ company: "acme", categories: ["ENGINEERING", "DATA_AI", "SALES_MARKETING"] });
    expect(sponsored).toBe(acmeEngData); // Globex has only 2 filings, Initech none
    expect(sponsored).toBeGreaterThan(0);
  });
});
