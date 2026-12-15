import { chromium } from "playwright-core";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const sources = process.argv.length > 2
  ? process.argv.slice(2)
  : [
      "https://archive.org/download/Nosferatu1922/Nosferatu.mp4",
      "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
    ];
const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const page = await browser.newPage();
for (const src of sources) {
  const result = await page.evaluate(async (url) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.src = url;
    document.body.appendChild(video);
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ url, state: "timeout", readyState: video.readyState }), 20000);
      video.addEventListener("loadedmetadata", () => {
        clearTimeout(timer);
        resolve({ url, state: "metadata", readyState: video.readyState, duration: Math.round(video.duration) });
      });
      video.addEventListener("error", () => {
        clearTimeout(timer);
        resolve({ url, state: "error", code: video.error?.code ?? null });
      });
    });
  }, src);
  console.log(JSON.stringify(result));
}
await browser.close();
