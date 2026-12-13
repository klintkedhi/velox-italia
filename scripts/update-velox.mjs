// Scarica da OpenStreetMap tutti gli autovelox d'Italia e le strade su cui si trovano.
// Lavora a riquadri (2°×2°) salvati in data/cache/osm/: se un riquadro fallisce,
// rilanciando lo script si riparte solo da quelli mancanti.
// Uso: npm run update-velox  (poi: npm run build-data)
//      npm run update-velox -- --force   per riscaricare tutto
import { mkdir, writeFile, access } from 'node:fs/promises';

const CACHE = new URL('../data/cache/osm/', import.meta.url);
const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const FORCE = process.argv.includes('--force');
const STEP = 2;
const ROADS = 'motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|road';

const tiles = [];
for (let s = 35.4; s < 47.1; s += STEP)
  for (let w = 6.6; w < 18.6; w += STEP) tiles.push([s, w, Math.min(s + STEP, 47.1), Math.min(w + STEP, 18.6)]);
// --reverse: parte dal nord. Utile per lanciare un secondo download in parallelo,
// che si incontra a metà con il primo (i riquadri già salvati vengono saltati).
if (process.argv.includes('--reverse')) tiles.reverse();

await mkdir(CACHE, { recursive: true });
const exists = (u) => access(u).then(() => true, () => false);

let done = 0, failed = 0;
for (const [s, w, n, e] of tiles) {
  const name = `tile_${s.toFixed(1)}_${w.toFixed(1)}.json`;
  const file = new URL(name, CACHE);
  if (!FORCE && (await exists(file))) { done++; continue; }

  const bbox = `${s},${w},${n},${e}`;
  const query = `[out:json][timeout:180];
node["highway"="speed_camera"](${bbox})->.c;
.c out;
way(around.c:25)["highway"~"^(${ROADS})$"];
out tags geom;`;

  const data = await overpass(query, name);
  if (!data) { failed++; continue; }
  await writeFile(file, JSON.stringify(data.elements));
  const cams = data.elements.filter((x) => x.type === 'node').length;
  console.log(`✓ ${name}: ${cams} autovelox`);
  done++;
}
console.log(`\nRiquadri pronti: ${done}/${tiles.length}${failed ? ` — ${failed} falliti, rilancia lo script per riprovarli` : ''}`);
process.exit(failed ? 1 : 0);

async function overpass(query, label) {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of SERVERS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'User-Agent': 'velox-italia-updater/1.0' },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.timeout(200000),
        });
        if (res.ok) return await res.json();
        console.warn(`  ${label}: ${new URL(url).host} HTTP ${res.status}`);
      } catch (err) {
        console.warn(`  ${label}: ${new URL(url).host} ${err.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 10000 * (attempt + 1)));
  }
  console.warn(`✗ ${label}: non scaricato`);
  return null;
}
