// End-to-end check of both sides of the portal against a running API and web app.
// 1. A new job seeker signs up, uploads a resume and searches real jobs.
// 2. They Easy Apply to a demo company's job.
// 3. In a second window the demo employer gets a live notification, opens the applicant and moves them to Interview.
// 4. The job seeker's window shows the move live (toast and board), with no reload.
// Needs WEB_URL (default http://localhost:4173) pointing at a web app wired to the API.
import { chromium } from "playwright";

const WEB = process.env.WEB_URL ?? "http://localhost:4173";
const SHOTS = process.env.SHOTS_DIR;
const browser = await chromium.launch();
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const newPage = async () => (await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 })).newPage();

try {
  // Job seeker
  const seeker = await newPage();
  const email = `e2e-${Date.now()}@example.com`;
  await seeker.goto(`${WEB}/signup`);
  await seeker.fill('input[autocomplete="name"]', "Sam Patel");
  await seeker.fill('input[autocomplete="email"]', email);
  await seeker.fill('input[autocomplete="new-password"]', "e2e-password-1");
  await seeker.click("button:has-text('Create account')");
  await seeker.waitForURL(/\/profile/);
  await seeker.setInputFiles('input[aria-label="Resume file"]', {
    name: "sam-patel.txt", mimeType: "text/plain",
    buffer: Buffer.from("Sam Patel\nData engineer\nSkills: Python, SQL, Spark, Airflow, AWS, Docker\nBuilt batch pipelines in Airflow and Spark."),
  });
  await seeker.waitForSelector("text=sam-patel.txt");
  console.log(`Signed up ${email} and uploaded a resume.`);

  await seeker.fill('[aria-label="Search jobs"]', "remote data engineer");
  await seeker.press('[aria-label="Search jobs"]', "Enter");
  await seeker.waitForSelector("[data-testid=understood]");
  const count = await seeker.textContent(".results-head strong");
  console.log("Search:", count.replace(/\s+/g, " ").trim());
  await seeker.waitForSelector(".detail h1");
  await shot(seeker, "1-search");

  // Easy Apply to a demo employer job, found through the company page.
  await seeker.goto(`${WEB}/companies/northwind-labs`);
  const card = seeker.locator(".job-card", { hasText: "Data Engineer" }).first();
  const jobId = await card.getAttribute("data-job-id");
  await seeker.goto(`${WEB}/jobs/${jobId}`);
  await seeker.click("button:has-text('Easy Apply')");
  await seeker.fill(".modal textarea", "I build data pipelines in Python and Spark.");
  await seeker.click("button:has-text('Submit application')");
  await seeker.waitForSelector("text=Applied");
  console.log(`Easy Applied to job ${jobId}.`);
  await seeker.goto(`${WEB}/applications`);
  const cardIn = (col) => seeker.locator(`[data-testid=col-${col}] .app-card[data-job-id="${jobId}"]`);
  await cardIn("APPLIED").waitFor();

  // Employer
  const employer = await newPage();
  await employer.goto(`${WEB}/login`);
  await employer.click("text=Employer demo");
  await employer.click("button:has-text('Sign in')");
  await employer.waitForURL((u) => !u.pathname.startsWith("/login"));
  await employer.goto(`${WEB}/employer/jobs/${jobId}`);
  await employer.locator(".job-card-btn", { hasText: "Sam Patel" }).first().click();
  await employer.waitForSelector(".resume-text");
  await shot(employer, "2-applicants");
  const before = Date.now();
  await employer.click("button:has-text('Move to interview')");
  console.log("Employer moved Sam Patel to Interview.");

  await cardIn("INTERVIEW").waitFor({ timeout: 8000 }).catch(() => fail("job seeker's board did not update live"));
  await seeker.locator(".toast", { hasText: "interview" }).waitFor({ timeout: 8000 }).catch(() => fail("job seeker got no live notification"));
  console.log(`Job seeker saw the move live in ${Date.now() - before} ms.`);
  await shot(seeker, "3-live-update");
  if (!process.exitCode) console.log("E2E PASS");
} finally {
  await browser.close();
}
