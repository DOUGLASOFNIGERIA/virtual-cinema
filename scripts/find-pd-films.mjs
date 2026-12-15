// Find archive.org movie items with a directly playable MP4 for a list of films.
// Usage: node scripts/find-pd-films.mjs
const titles = [
  "Night of the Living Dead",
  "Charade",
  "Sherlock Jr",
  "The Kid Chaplin",
  "Detour",
  "Carnival of Souls",
  "House on Haunted Hill",
  "D.O.A.",
  "Meet John Doe",
  "The Hitch-Hiker",
  "Battleship Potemkin",
  "Plan 9 from Outer Space",
  "The Cabinet of Dr. Caligari",
  "A Trip to the Moon",
  "The Stranger 1946",
  "M 1931",
  "The 39 Steps",
];

async function json(url, attempts = 4) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "VirtualCinema-Catalog/1.0" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

for (const title of titles) {
  try {
    const query = encodeURIComponent(`title:("${title}") AND mediatype:movies`);
    const search = await json(
      `https://archive.org/advancedsearch.php?q=${query}&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&rows=6&page=1&output=json`,
    );
    const docs = search?.response?.docs ?? [];
    let picked = null;
    for (const doc of docs) {
      const meta = await json(`https://archive.org/metadata/${doc.identifier}`);
      const mp4 = (meta.files ?? []).find((file) => /\.mp4$/i.test(file.name) && Number(file.size ?? 0) > 20_000_000);
      if (mp4) {
        picked = { identifier: doc.identifier, title: meta.metadata?.title ?? doc.title, year: meta.metadata?.year ?? doc.year, file: mp4.name, sizeMb: Math.round(Number(mp4.size) / 1e6) };
        break;
      }
    }
    console.log(picked ? `${title} => ${JSON.stringify(picked)}` : `${title} => NOT FOUND`);
  } catch (error) {
    console.log(`${title} => ERROR ${error.message}`);
  }
}
