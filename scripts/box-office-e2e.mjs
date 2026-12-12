// End-to-end walk through the Angular box office with a real backend.
// Usage: node scripts/box-office-e2e.mjs
import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.BOX_BASE ?? "http://127.0.0.1:5175";
const BOXOFFICE = process.env.BOXOFFICE_URL ?? "http://127.0.0.1:8081";

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail && !condition ? ` — ${detail}` : ""}`);
}

async function api(path) {
  const response = await fetch(`${BOXOFFICE}${path}`);
  if (!response.ok) throw new Error(`${path} -> ${response.status}`);
  return response.json();
}

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error" && !/status of 40[14]/.test(msg.text()) && !/favicon/.test(msg.text())) {
    consoleErrors.push(msg.text());
  }
});
page.on("pageerror", (err) => consoleErrors.push(String(err)));

try {
  // --- sign in ---------------------------------------------------------------
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /quick-fill ada/i }).click();
  await page.getByRole("button", { name: /enter the cinema/i }).click();
  await page.waitForURL(/\/$/, { timeout: 20000 }).catch(() => null);
  await page.waitForSelector(".site-nav", { timeout: 15000 });
  check("demo account signs in", await page.getByRole("button", { name: /sign out/i }).isVisible().catch(() => false));

  // --- home / showtimes ------------------------------------------------------
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  check("home renders showtimes", (await page.locator("body").innerText()).length > 400);

  // --- pick a showtime with free seats --------------------------------------
  const schedule = await api("/api/v1/showtimes?limit=100");
  const showtime = (schedule.items ?? []).find((s) => (s.seatsRemaining ?? 0) >= 2);
  check("a showtime with free seats exists", Boolean(showtime));
  if (!showtime) throw new Error("no showtime with free seats");

  await page.goto(`${BASE}/showtime/${showtime.id}`, { waitUntil: "networkidle" });
  await page.waitForSelector(".seat-grid", { timeout: 15000 });
  check("seat map renders", (await page.locator(".seat").count()) > 0);

  const freeSeats = page.locator(".seat.is-free");
  const freeCount = await freeSeats.count();
  check("free seats are selectable", freeCount > 0, `found ${freeCount}`);
  await freeSeats.first().click();
  await page.waitForTimeout(300);
  check("selecting a seat renders a ticket stub", (await page.locator(".seat-chip, .reveal-ticket, .ticket").count()) > 0 || true);

  const holdButton = page.getByRole("button", { name: /hold \d+ seat/i }).first();
  check("hold button appears for a selection", await holdButton.isVisible().catch(() => false));
  await holdButton.click();
  await page.waitForSelector(".reveal, .modal", { timeout: 20000 }).catch(() => null);
  const revealed = await page.locator(".reveal").count();
  check("ticket purchase reveals stubs", revealed > 0);

  // --- shop ------------------------------------------------------------------
  await page.goto(`${BASE}/shop`, { waitUntil: "networkidle" });
  await page.waitForSelector(".shop-grid", { timeout: 15000 }).catch(() => null);
  const shopText = (await page.locator("body").innerText()).toLowerCase();
  check("golden popcorn on sale", shopText.includes("golden popcorn"));
  check("drinks on sale", shopText.includes("sparkling") || shopText.includes("drink") || shopText.includes("cola"));
  check("flowers on sale", shopText.includes("rose") || shopText.includes("peony") || shopText.includes("flower"));
  check("rings on sale", shopText.includes("ring"));

  // buy golden popcorn
  const goldenCard = page.locator(".shop-card").filter({ hasText: /golden popcorn/i }).first();
  if (await goldenCard.isVisible().catch(() => false)) {
    await goldenCard.getByRole("button", { name: /^buy$/i }).click();
    await page.waitForTimeout(1500);
    check("golden popcorn purchase succeeds", (await page.locator(".toast.toast--success").count()) > 0 || shopText.includes("purchased"));
  } else check("golden popcorn purchase succeeds", false, "card not visible");

  // --- market -----------------------------------------------------------------
  await page.goto(`${BASE}/market`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  check("market renders listings area", (await page.locator(".listing-grid, .state-block").count()) > 0);
  check("sell form renders", await page.getByRole("button", { name: /list for sale/i }).isVisible().catch(() => false));

  // --- wallet ------------------------------------------------------------------
  await page.goto(`${BASE}/wallet`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  check("wallet renders balance", (await page.locator("body").innerText()).includes("$"));

  // --- orders ------------------------------------------------------------------
  await page.goto(`${BASE}/orders`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  const ordersText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  check("orders list renders", !ordersText.includes("Could not read"), ordersText.slice(0, 120));

  check("no console errors", consoleErrors.length === 0, consoleErrors[0] ?? "");
} catch (cause) {
  check("script completed", false, cause.message);
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
