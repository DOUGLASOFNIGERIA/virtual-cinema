// Enrich the film catalogue from Wikidata and emit reviewed SQL.
//
// For every film in the database (title + year), this script finds the best
// matching Wikidata film item, reads director (P57), country (P495),
// language (P364) and original title (P1476), and writes an UPDATE per film.
// Ambiguous or low-confidence matches are reported and skipped - nothing is
// guessed.
//
// Usage: node scripts/enrich-movies-wikidata.mjs [--apply]
//   (without --apply it only writes .data/wikidata-enrich.sql)
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const BOXOFFICE = process.env.BOXOFFICE_URL ?? "https://virtual-cinema-web-zeta.vercel.app/boxoffice-api";

const CACHE_DIR = ".data/wikidata-cache";
let lastCall = 0;

async function fetchJson(url, attempts = 6) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = `${CACHE_DIR}/${Buffer.from(url).toString("base64url").slice(0, 180)}.json`;
  if (fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, "utf8"));

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // Be a polite client: at most ~2 requests per second, slower after a 429.
    const wait = Math.max(0, 500 - (Date.now() - lastCall));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();
    try {
      const response = await fetch(url, { headers: { "user-agent": "VirtualCinema-Catalog/1.0 (catalogue enrichment; contact: ops@virtualcinema.example)" } });
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after")) || 5 * attempt;
        await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      fs.writeFileSync(cachePath, JSON.stringify(data), "utf8");
      return data;
    } catch (error) {
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

async function loadFilms() {
  const films = [];
  let page = 1;
  for (;;) {
    const response = await fetchJson(`${BOXOFFICE}/api/v1/movies?limit=48&page=${page}&sort=title`);
    films.push(...(response.items ?? []));
    if (!response.hasMore) break;
    page += 1;
    if (page > 20) break;
  }
  return films;
}

async function searchEntities(title) {
  const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(title)}&language=en&uselang=en&type=item&limit=12&format=json`;
  const result = await fetchJson(url);
  return (result.search ?? []).map((entry) => entry.id);
}

async function entity(id) {
  return fetchJson(`https://www.wikidata.org/wiki/Special:EntityData/${id}.json`);
}

function claimValues(data, property) {
  const claims = data?.claims?.[property] ?? [];
  return claims
    .filter((claim) => claim.rank !== "deprecated" && claim.mainsnak?.datavalue)
    .map((claim) => claim.mainsnak.datavalue.value);
}

function itemId(value) {
  return typeof value === "object" && value ? value.id : null;
}

function yearOf(data) {
  const times = claimValues(data, "P577");
  for (const time of times) {
    const match = String(time?.time ?? "").match(/^[+-](\d{4})/);
    if (match) return Number(match[1]);
  }
  return null;
}

const labelCache = new Map();
async function labels(ids) {
  const wanted = [...new Set(ids.filter(Boolean))].filter((id) => !labelCache.has(id));
  for (let index = 0; index < wanted.length; index += 40) {
    const batch = wanted.slice(index, index + 40);
    const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${batch.join("|")}&props=labels&languages=en|mul&format=json`;
    const result = await fetchJson(url);
    for (const [id, data] of Object.entries(result.entities ?? {})) {
      labelCache.set(id, data.labels?.en?.value ?? data.labels?.mul?.value ?? null);
    }
  }
  return ids.map((id) => labelCache.get(id) ?? null);
}

function sqlString(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
}

const films = await loadFilms();
console.log(`films: ${films.length}`);

const updates = [];
const report = [];

for (const film of films) {
  const candidates = await searchEntities(film.title);
  let chosen = null;
  const plausible = [];
  for (const id of candidates.slice(0, 8)) {
    const data = (await entity(id)).entities?.[id];
    if (!data) continue;
    const types = claimValues(data, "P31").map(itemId);
    const isFilm = types.some((type) => type === "Q11424" || type === "Q24856" || type === "Q506240" || type === "Q202866" || type === "Q15416" || type === "Q1261214");
    if (!isFilm) continue;
    const year = yearOf(data);
    const label = data.labels?.en?.value ?? data.labels?.mul?.value ?? "";
    const titleMatches = normalize(label) === normalize(film.title) || normalize(label).includes(normalize(film.title));
    const yearMatches = year !== null && Math.abs(year - film.releaseYear) <= 1;
    if (titleMatches && yearMatches) plausible.push({ id, data, year, label });
  }
  if (plausible.length === 1) chosen = plausible[0];
  else if (plausible.length > 1) {
    // Prefer the exact label match when it is unique.
    const exact = plausible.filter((item) => normalize(item.label) === normalize(film.title));
    if (exact.length === 1) chosen = exact[0];
  }

  if (!chosen) {
    report.push(`SKIP ${film.title} (${film.releaseYear}) - ${plausible.length ? "ambiguous" : "no confident match"}`);
    continue;
  }

  const directorIds = claimValues(chosen.data, "P57").map(itemId).filter(Boolean);
  const countryIds = claimValues(chosen.data, "P495").map(itemId).filter(Boolean);
  const languageIds = claimValues(chosen.data, "P364").map(itemId).filter(Boolean);
  const originalTitles = claimValues(chosen.data, "P1476").map((value) => value?.text).filter(Boolean);

  const [directors, countries, languages] = await Promise.all([
    labels(directorIds),
    labels(countryIds),
    labels(languageIds),
  ]);

  const director = directors.filter(Boolean).join(", ") || null;
  const country = countries.filter(Boolean).join(", ") || null;
  const language = languages.filter(Boolean).join(", ") || null;
  const originalTitle = originalTitles[0] ?? null;

  updates.push(
    `UPDATE movies SET director = ${sqlString(director)}, country = ${sqlString(country)}, language = ${sqlString(language)}, original_title = ${sqlString(originalTitle)} WHERE slug = ${sqlString(film.slug)};`,
  );
  report.push(`OK   ${film.title} (${film.releaseYear}) <- ${chosen.id}${chosen.year !== film.releaseYear ? ` [wikidata ${chosen.year}]` : ""} | ${director ?? "-"} | ${country ?? "-"} | ${language ?? "-"}`);
}

fs.mkdirSync(".data", { recursive: true });
fs.writeFileSync(".data/wikidata-enrich.sql", updates.join("\n") + "\n", "utf8");
console.log(report.join("\n"));
console.log(`\nupdates: ${updates.length}, skipped: ${films.length - updates.length}`);
console.log("SQL written to .data/wikidata-enrich.sql");

if (process.argv.includes("--apply")) {
  const databaseUrl = fs
    .readFileSync(".data/.env.vercel", "utf8")
    .split(/\r?\n/)
    .find((line) => line.startsWith("DATABASE_URL="))
    ?.replace(/^DATABASE_URL=/, "")
    .replace(/^"|"$/g, "");
  if (!databaseUrl) throw new Error("DATABASE_URL not found in .data/.env.vercel");
  execFileSync("tools/pgsql/bin/psql.exe", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-q", "-f", ".data/wikidata-enrich.sql"], { stdio: "inherit" });
  console.log("applied to the database");
}
