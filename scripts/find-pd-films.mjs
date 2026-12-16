// List archive.org movie items with playable MP4s for a set of search terms.
// Titles/years come from the item metadata - nothing is guessed.
// Usage: node scripts/find-pd-films.mjs [--all]
const titles = [
  "Night of the Living Dead",
  "Charade",
  "Sherlock Jr.",
  "The Cabinet of Dr. Caligari",
  "House on Haunted Hill",
  "Plan 9 from Outer Space",
  "Carnival of Souls",
  "Detour 1945",
  "D.O.A. 1949",
  "The Hitch-Hiker",
  "Suddenly 1954",
  "Beat the Devil",
  "The Last Man on Earth 1964",
  "Little Shop of Horrors 1960",
  "The Brain That Wouldn't Die",
  "Santa Claus Conquers the Martians",
  "Sita Sings the Blues",
  "Elephants Dream",
  "Sintel",
  "Big Buck Bunny",
  "Man with a Movie Camera",
  "The Kid Charlie Chaplin",
  "Metropolis 1927",
];

async function json(url, attempts = 4) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "VirtualCinema-Catalog/1.0" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
    }
  }
}

for (const title of titles) {
  try {
    const query = encodeURIComponent(`title:("${title}") AND mediatype:movies`);
    const search = await json(
      `https://archive.org/advancedsearch.php?q=${query}&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&rows=8&page=1&output=json`,
    );
    const docs = search?.response?.docs ?? [];
    const found = [];
    for (const doc of docs.slice(0, 5)) {
      const meta = await json(`https://archive.org/metadata/${doc.identifier}`);
      const mp4 = (meta.files ?? []).find((file) => /\.mp4$/i.test(file.name) && Number(file.size ?? 0) > 50_000_000);
      if (mp4) found.push(`${doc.identifier} | ${meta.metadata?.title ?? doc.title} | ${meta.metadata?.year ?? doc.year ?? "?"} | ${mp4.name} | ${Math.round(Number(mp4.size) / 1e6)}MB`);
    }
    console.log(`\n## ${title}`);
    console.log(found.length ? found.join("\n") : "NOT FOUND");
  } catch (error) {
    console.log(`\n## ${title}\nERROR ${error.message}`);
  }
}
