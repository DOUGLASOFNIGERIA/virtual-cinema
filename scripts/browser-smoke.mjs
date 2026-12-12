// Headless smoke test for the three front ends using the locally installed Edge.
// Usage: node scripts/browser-smoke.mjs [url ...]
import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const targets = process.argv.slice(2);
const urls = targets.length
  ? targets
  : ["http://127.0.0.1:5173/", "http://127.0.0.1:5174/", "http://127.0.0.1:5175/"];

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
let failed = 0;

for (const url of urls) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err)));

  try {
    const response = await page.goto(url, { waitUntil: "networkidle", timeout: 20000 });
    const title = await page.title();
    const text = (await page.locator("body").innerText({ timeout: 8000 })).replace(/\s+/g, " ").trim();
    const status = response?.status() ?? 0;
    const ok = status >= 200 && status < 400 && text.length > 20 && errors.length === 0;
    if (!ok) failed += 1;
    console.log(`${ok ? "PASS" : "FAIL"} ${url} status=${status} title="${title}" errors=${errors.length}`);
    console.log(`     text: ${text.slice(0, 160)}`);
    if (errors.length) console.log(`     first error: ${errors[0].slice(0, 220)}`);
    await page.screenshot({ path: `.data/screens/${url.replace(/[^a-z0-9]+/gi, "_")}.png`, fullPage: false });
  } catch (cause) {
    failed += 1;
    console.log(`FAIL ${url} -> ${cause.message}`);
  } finally {
    await context.close();
  }
}

await browser.close();
console.log(failed ? `\n${failed} target(s) failed` : "\nall targets rendered");
process.exit(failed ? 1 : 0);
