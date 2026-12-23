// End-to-end check against the real API: two browser windows signed in as the same user.
// Window A applies to a job and moves it to Interview; window B must show both changes live.
// Needs the API on :4000 and the web app on WEB_URL (default http://localhost:4173).
import { chromium } from "playwright";

const WEB = process.env.WEB_URL ?? "http://localhost:4173";
const SHOTS = process.env.SHOTS_DIR;
const browser = await chromium.launch();
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };

try {
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    await page.goto(WEB);
    await page.fill('input[autocomplete="username"]', "user3@example.com");
    await page.click("button:has-text('Sign in')");
    await page.waitForSelector("text=Live");
    return page;
  };
  const a = await open();
  const b = await open();

  await a.fill('[aria-label="Search jobs"]', "remote python jobs over 150k");
  await a.click("form.searchbar button");
  await a.waitForSelector("[data-testid=understood]");
  const understood = await a.textContent("[data-testid=understood]");
  console.log("Search:", understood.replace(/\s+/g, " ").trim());
  if (SHOTS) await a.screenshot({ path: `${SHOTS}/1-search.png` });

  const first = a.locator("li.job", { has: a.locator("button:has-text('Apply')") }).first();
  const title = (await first.locator("strong").textContent()).trim();
  const jobId = await first.getAttribute("data-job-id");
  const before = await b.locator("[data-testid=col-APPLIED] .app-card").count();
  await first.locator("button:has-text('Apply')").click();

  // Cards are matched by job id, not title, since several jobs can share a title.
  const cardIn = (page, col) => page.locator(`[data-testid=col-${col}] .app-card[data-job-id="${jobId}"]`);
  await cardIn(b, "APPLIED").waitFor({ timeout: 5000 }).catch(() => fail("window B did not receive the new application live"));
  const after = await b.locator("[data-testid=col-APPLIED] .app-card").count();
  console.log(`Applied to "${title}". Window B Applied column: ${before} -> ${after} (no reload)`);

  await cardIn(a, "APPLIED").locator("button:has-text('Interview')").click();
  await cardIn(b, "INTERVIEW").waitFor({ timeout: 5000 }).catch(() => fail("window B did not see the move to Interview"));
  console.log("Moved to Interview in window A; window B updated live.");
  if (SHOTS) {
    await b.waitForTimeout(300);
    await b.screenshot({ path: `${SHOTS}/2-live-board.png` });
  }
  if (!process.exitCode) console.log("E2E PASS");
} finally {
  await browser.close();
}
