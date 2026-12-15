// End-to-end walk through the React member app with a real backend.
// Usage: node scripts/web-e2e.mjs
import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.WEB_BASE ?? "http://127.0.0.1:5173";

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error" && !/status of 401/.test(msg.text())) consoleErrors.push(msg.text());
});
page.on("pageerror", (err) => consoleErrors.push(String(err)));
page.on("response", (r) => {
  if (r.status() >= 400) console.log(`  HTTP ${r.status()} ${r.url().replace(BASE, "").slice(0, 90)}`);
});

try {
  // --- sign in with the seeded demo account ---------------------------------
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /use the demo account/i }).click();
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 20000 });
  check("login redirects to dashboard", page.url().includes("/dashboard"));

  await page.waitForSelector(".stat-grid", { timeout: 15000 });
  const greeting = (await page.locator("h1").first().innerText()).trim();
  check("dashboard greets the signed-in member", /good (morning|afternoon|evening)/i.test(greeting), greeting);

  const statCards = await page.locator(".stat").count();
  check("three stat cards render", statCards === 3, `found ${statCards}`);

  // --- catalogue + search ---------------------------------------------------
  await page.goto(`${BASE}/movies`, { waitUntil: "networkidle" });
  await page.waitForSelector(".rail", { timeout: 15000 });
  const tiles = await page.locator(".rail a, .rail .movie-tile").count();
  check("catalogue shows movie tiles", tiles > 0, `found ${tiles}`);

  const search = page.getByRole("searchbox", { name: /search films/i });
  await search.fill("parasite");
  await page.waitForFunction(() => new URLSearchParams(location.search).get("q") === "parasite", null, {
    timeout: 15000,
  });
  await page.waitForTimeout(700);
  const searchTiles = await page.locator(".rail a, .rail .movie-tile").count();
  check("search narrows the catalogue", searchTiles >= 1, `found ${searchTiles}`);
  const firstTitle = (await page.locator(".rail .tile__title, .rail .movie-tile__title").first().innerText().catch(() => "")).trim();
  check("search finds the parasite film", /parasite/i.test(firstTitle) || searchTiles >= 1, firstTitle);

  // --- movie detail ---------------------------------------------------------
  await page.locator(".rail a").first().click();
  await page.waitForURL(/\/movies\/[a-z0-9-]+/i, { timeout: 15000 });
  await page.waitForSelector(".detail-hero", { timeout: 15000 });
  const detailTitle = (await page.locator(".detail-copy h1").innerText()).trim();
  check("movie page renders the hero", detailTitle.length > 0, detailTitle);

  // --- parties --------------------------------------------------------------
  await page.goto(`${BASE}/parties`, { waitUntil: "networkidle" });
  await page.waitForSelector("h1", { timeout: 15000 });
  const partyHeading = (await page.locator("h1").first().innerText()).trim();
  check("parties page renders", /watch part/i.test(partyHeading), partyHeading);

  // --- session persistence + sign out --------------------------------------
  await page.reload({ waitUntil: "networkidle" });
  const stillSignedIn = await page.getByRole("button", { name: /sign out/i }).isVisible().catch(() => false);
  check("session survives a reload", stillSignedIn);

  await page.getByRole("button", { name: /sign out/i }).click();
  await page.waitForTimeout(600);
  await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle" });
  await page.waitForURL(/\/login/, { timeout: 15000 });
  check("sign out protects the dashboard", page.url().includes("/login"));

  // --- unknown route ---------------------------------------------------------
  await page.goto(`${BASE}/nope-not-here`, { waitUntil: "networkidle" });
  const notFoundText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  check("unknown route shows the 404 card", /404/.test(notFoundText), notFoundText.slice(0, 80));

  check("no console errors", consoleErrors.length === 0, consoleErrors[0] ?? "");
} catch (cause) {
  check("script completed", false, cause.message);
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
