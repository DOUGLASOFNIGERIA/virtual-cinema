// Live end-to-end check against the single deployed origin.
// Usage: node scripts/live-e2e.mjs
import { chromium } from "playwright-core";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const BASE = process.env.LIVE_BASE ?? "https://virtual-cinema-web-zeta.vercel.app";
  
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
  // --- member app ----------------------------------------------------------
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  check("lobby renders", (await page.locator("body").innerText()).includes("VIRTUAL CINEMA"));

  const partyHref = await page.getByRole("link", { name: "Party rooms" }).first().getAttribute("href");
  const boxHref = await page.getByRole("link", { name: "Box office" }).first().getAttribute("href");
  check("party room link stays on the one origin", partyHref === "/party/", `href=${partyHref}`);
  check("box office link stays on the one origin", boxHref === "/boxoffice/", `href=${boxHref}`);

  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /use the demo account/i }).click();
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 25000 });
  await page.waitForSelector(".stat-grid", { timeout: 20000 });
  check("live sign-in reaches the dashboard", true);
  check("dashboard loads wallet + parties from the live API", (await page.locator(".stat").count()) === 3);

  // Keep the demo wallet funded so repeated runs do not run dry.
  await page.evaluate(async () => {
    const raw = localStorage.getItem("vc.session");
    if (!raw) return;
    const session = JSON.parse(raw);
    await fetch("/boxoffice-api/api/v1/wallet/topup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.accessToken}`,
        "Idempotency-Key": `e2e-topup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      },
      body: JSON.stringify({ amountCents: 20000 }),
    });
  });

  // --- catalogue through the box office service ----------------------------
  await page.goto(`${BASE}/movies`, { waitUntil: "networkidle" });
  await page.waitForSelector(".rail", { timeout: 20000 });
  check("catalogue renders from the live box office API", (await page.locator(".rail a, .rail .movie-tile").count()) > 0);

  await page.goto(`${BASE}/movies/parasite`, { waitUntil: "networkidle" });
  await page.waitForSelector(".detail-hero", { timeout: 20000 });
  check("deep-linked movie page renders", (await page.locator(".detail-copy h1").innerText()).includes("Parasite"));

  // --- party room ----------------------------------------------------------
  await page.goto(`${BASE}/party/`, { waitUntil: "networkidle" });
  check("party app renders under /party/", (await page.locator("body").innerText()).includes("WATCH PARTY ROOM"));

  // create a party and chat over the live WebSocket
  await page.waitForSelector(".side-card", { timeout: 20000 }).catch(() => null);
  const partyTitle = `Live Night ${Date.now().toString(36)}`;
  const nameInput = page.getByPlaceholder(/friday night frights/i).first();
  if (await nameInput.isVisible().catch(() => false)) {
    await nameInput.fill(partyTitle);
    await page.getByRole("button", { name: /create party/i }).first().click();
    await page.waitForURL(/\/party\/[0-9a-f-]+/i, { timeout: 25000 });
    await page.waitForSelector(".composer", { timeout: 20000 });
    check("live party room opens", (await page.locator("body").innerText()).includes(partyTitle));

    const probe = `Live chat ${Date.now().toString(36)}`;
    await page.locator(".composer-input").fill(probe);
    await page.getByRole("button", { name: /^send$/i }).click();
    await page.waitForFunction((text) => document.body.innerText.includes(text), probe, { timeout: 20000 });
    check("chat round-trips over the live WebSocket", true);

    // --- real video + buffering UI -------------------------------------
    await page.waitForSelector("video.video-el", { timeout: 20000 });
    await page
      .waitForFunction(
        () => {
          const video = document.querySelector("video.video-el");
          return video && video.readyState >= 1;
        },
        null,
        { timeout: 30000 },
      )
      .catch(() => null);
    const buffered = await page.evaluate(() => {
      const video = document.querySelector("video.video-el");
      return video ? { readyState: video.readyState, networkState: video.networkState } : null;
    });
    check("video element is mounted for the room", Boolean(buffered));
    check("video source loads (metadata ready)", (buffered?.readyState ?? 0) >= 1, JSON.stringify(buffered));
    check("buffer health HUD is visible", /buffer/i.test(await page.locator(".video-hud").innerText()));

    await page.locator(".play-btn").click();
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video.video-el");
        return video && !video.paused && video.currentTime > 0.5;
      },
      null,
      { timeout: 30000 },
    );
    check("host playback actually plays the video", true);
  } else {
    check("live party room opens", false, "party composer not visible (session not shared?)");
  }

  // --- box office ----------------------------------------------------------
  await page.goto(`${BASE}/boxoffice/`, { waitUntil: "networkidle" });
  await page.waitForSelector(".site-nav", { timeout: 45000 });
  const boxText = (await page.locator("body").innerText()).toLowerCase();
  check("box office renders under /boxoffice/", boxText.includes("box office"));
  check("box office lists live showtimes", !boxText.includes("projector is warming up") || boxText.includes("tonight at the cinema"));

  await page.goto(`${BASE}/boxoffice/films`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  check("box office deep link /films renders", (await page.locator("body").innerText()).toLowerCase().includes("every film"));

  // buy golden popcorn through the live box office API
  await page.goto(`${BASE}/boxoffice/shop`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  const golden = page.locator(".shop-card").filter({ hasText: /golden popcorn/i }).first();
  if (await golden.isVisible().catch(() => false)) {
    await golden.getByRole("button", { name: /^buy$/i }).click();
    await page.waitForSelector(".toast", { timeout: 15000 }).catch(() => null);
    const toastText = (await page.locator(".toast").allInnerTexts()).join(" | ");
    check("golden popcorn purchase works live", /purchased/i.test(toastText), toastText.slice(0, 160));
  } else {
    check("golden popcorn purchase works live", false, "golden popcorn card missing");
  }

  // --- ticket -> watch flow -------------------------------------------------
  const schedule = await page.evaluate(async () => {
    const response = await fetch("/boxoffice-api/api/v1/showtimes?limit=100");
    const data = response.ok ? await response.json() : { items: [] };
    const streamable = new Set();
    const seen = new Set();
    for (const item of data.items ?? []) {
      if ((item.seatsRemaining ?? 0) < 1 || !item.movie?.slug || seen.has(item.movie.slug)) continue;
      seen.add(item.movie.slug);
      const detail = await fetch(`/boxoffice-api/api/v1/movies/${item.movie.slug}`).then((r) => (r.ok ? r.json() : null));
      if (detail?.movie?.streamUrl) streamable.add(item.movie.slug);
    }
    return { items: data.items ?? [], streamable: [...streamable] };
  });
  const screening = (schedule.items ?? []).find(
    (item) => (item.seatsRemaining ?? 0) >= 1 && schedule.streamable.includes(item.movie?.slug),
  );
  if (!screening) {
    check("a bought ticket can be watched", false, "no showtime with free seats");
  } else {
    await page.goto(`${BASE}/boxoffice/showtime/${screening.id}`, { waitUntil: "networkidle" });
    await page.waitForSelector(".seat.is-free", { timeout: 25000 });
    await page.locator(".seat.is-free").first().click();
    await page.getByRole("button", { name: /hold \d+ seat/i }).first().click();
    await page.waitForSelector(".reveal", { timeout: 30000 });
    await page.getByRole("link", { name: /view order/i }).click();
    await page.waitForURL(/\/boxoffice\/orders\/[0-9a-f-]+/i, { timeout: 25000 });
    await page.waitForSelector("a.ticket__watch", { timeout: 25000 });
    check("the order offers a Watch film action", true);
    await page.locator("a.ticket__watch").first().click();
    await page.waitForURL(/\/boxoffice\/watch\//, { timeout: 25000 });
    await page.waitForSelector("video.watch-video", { timeout: 25000 });
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video.watch-video");
        return video && video.readyState >= 1;
      },
      null,
      { timeout: 40000 },
    );
    check("a bought ticket streams the film", true);
    check(
      "the screening plays the film itself, not the house reel",
      !(await page.locator("body").innerText()).includes("house demo reel"),
    );
  }

  // --- shared session across the three apps --------------------------------
  const session = await page.evaluate(() => localStorage.getItem("vc.session"));
  check("session is shared on one origin", Boolean(session));

  check("no console errors", consoleErrors.length === 0, consoleErrors[0] ?? "");
} catch (cause) {
  check("script completed", false, cause.message);
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
