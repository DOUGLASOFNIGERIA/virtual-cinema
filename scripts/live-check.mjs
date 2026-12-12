import { chromium } from "playwright-core";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const urls = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: EDGE, headless: true });
for (const url of urls) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    const text = (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
    console.log(`${url}\n  title="${await page.title()}"\n  rendered=${text.length > 20} text="${text.slice(0, 140)}"\n  pageerrors=${errors.length}`);
  } catch (cause) {
    console.log(`${url}\n  FAILED: ${cause.message}`);
  } finally {
    await page.close();
  }
}
await browser.close();
