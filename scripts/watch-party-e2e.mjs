// End-to-end walk through the Vue watch-party room with a real backend.
// Usage: node scripts/watch-party-e2e.mjs
import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.PARTY_BASE ?? "http://127.0.0.1:5174";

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

try {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /@ada/ }).click();
  await page.getByRole("button", { name: /enter the lounge/i }).click();
  await page.waitForSelector(".signed-in-card, .user-pill", { timeout: 20000 });
  check("demo account signs in", true);

  // create a party
  const title = `E2E Night ${Date.now().toString(36)}`;
  await page.locator(".side-card").first().getByPlaceholder(/friday night frights/i).fill(title);
  await page.getByRole("button", { name: /create party/i }).click();
  await page.waitForURL(/\/party\/[0-9a-f-]+/i, { timeout: 20000 });
  check("create party routes into the room", page.url().includes("/party/"));

  await page.waitForSelector(".composer", { timeout: 15000 });
  const roomTitle = (await page.locator("body").innerText()).includes(title);
  check("room shows the party title", roomTitle);

  // wait for websocket connection
  await page.waitForFunction(() => document.body.innerText.includes("Live"), null, { timeout: 15000 }).catch(() => null);

  // chat
  const probe = `Hello from e2e ${Date.now().toString(36)}`;
  await page.locator(".composer-input").fill(probe);
  await page.getByRole("button", { name: /^send$/i }).click();
  await page.waitForFunction((text) => document.body.innerText.includes(text), probe, { timeout: 15000 });
  check("chat message round-trips over the websocket", true);

  // reaction
  const reactionButtons = page.locator(".reaction-bar button, .reaction-picker button").first();
  if (await reactionButtons.isVisible().catch(() => false)) await reactionButtons.click();
  check("reactions bar renders", (await page.locator(".reaction-picker button, .reaction-bar button").count()) > 0);

  // invite
  await page.getByRole("button", { name: /invite/i }).first().click();
  await page.waitForSelector(".invite-share-block", { timeout: 10000 });
  const roomCode = (await page.locator(".invite-share-row.code + *, .invite-share-value.code").first().innerText().catch(() => "")).trim();
  check("invite panel shows a room code", roomCode.length >= 4, roomCode);
  // create a shareable invite link
  const createInvite = page.getByRole("button", { name: /create invite|copy link|make link|generate/i }).first();
  if (await createInvite.isVisible().catch(() => false)) await createInvite.click();
  await page.waitForTimeout(1200);
  check("invite modal renders share links", /invite-created|share/i.test(await page.locator(".invite-created, .invite-share-block").first().innerText()));

  // gifts
  await page.locator(".invite-created, .invite-share-block").first().scrollIntoViewIfNeeded();
  // close the invite modal first
  const closeInvite = page.getByRole("button", { name: /^close$/i }).first();
  if (await closeInvite.isVisible().catch(() => false)) await closeInvite.click();
  await page.locator(".composer").scrollIntoViewIfNeeded();
  const giftButton = page.getByRole("button", { name: /send a gift/i }).first();
  if (await giftButton.isVisible().catch(() => false)) await giftButton.click();
  await page.waitForSelector(".gift-panel", { timeout: 8000 }).catch(() => null);
  const giftCount = await page.locator(".gift-item").count();
  check("gift panel lists giftable items", giftCount > 0, `found ${giftCount}`);

  check("no console errors", consoleErrors.length === 0, consoleErrors[0] ?? "");
} catch (cause) {
  check("script completed", false, cause.message);
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
