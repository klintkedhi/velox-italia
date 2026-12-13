// Prezzi medi dei carburanti dai dati aperti MIMIT (Osservaprezzi carburanti), aggiornati ogni giorno.
// Calcola la mediana dei prezzi self-service, nazionale e per regione.
// Output: public/prezzi-carburanti.json
// Uso: npm run update-prezzi
import { readFile, writeFile } from 'node:fs/promises';

const BASE = 'https://www.mimit.gov.it/images/exportCSV/';
const FUELS = { Benzina: 'benzina', Gasolio: 'diesel', GPL: 'gpl', Metano: 'metano' };
const MAX_AGE_DAYS = 10; // ignoro i prezzi non comunicati di recente

const [prezzi, impianti] = await Promise.all([download('prezzo_alle_8.csv'), download('anagrafica_impianti_attivi.csv')]);

// Provincia (sigla) → regione, dai confini openpolis già usati da build-data.
const regionOf = new Map();
try {
  const geo = JSON.parse(await readFile(new URL('../data/cache/province.geojson', import.meta.url), 'utf8'));
  for (const f of geo.features) regionOf.set(f.properties.prov_acr, cleanRegion(f.properties.reg_name));
} catch {
  console.warn('Confini province non trovati (esegui prima npm run build-data): calcolo solo la media nazionale.');
}

// idImpianto → regione, e anagrafica degli impianti per la ricerca lungo il percorso
const impiantoRegione = new Map();
const stations = new Map();
for (const line of impianti.split('\n').slice(2)) {
  const c = line.split('|').map((v) => v.trim());
  if (c.length < 10) continue;
  const region = regionOf.get(c[7].toUpperCase());
  if (region) impiantoRegione.set(c[0], region);
  const lat = parseFloat(c[8]), lon = parseFloat(c[9]);
  // Coordinate plausibili per l'Italia (alcune righe le hanno invertite o a zero).
  if (lat > 35 && lat < 47.2 && lon > 6.5 && lon < 18.7) {
    stations.set(c[0], {
      lat, lon,
      brand: c[2] === 'Pompe Bianche' ? 'Pompa bianca' : c[2],
      motorway: c[3] === 'Autostradale',
      address: titleCase(c[5]),
      comune: titleCase(c[6]),
      prov: c[7],
      prices: {}, // fuel → { p, self, date }
    });
  }
}

const extraction = prezzi.match(/Estrazione del (\d{4}-\d{2}-\d{2})/)?.[1];
const ref = extraction ? new Date(extraction) : new Date();
const national = {};
const regions = {};
for (const line of prezzi.split('\n').slice(2)) {
  const [id, carb, prezzo, isSelf, dt] = line.split('|');
  const fuel = FUELS[carb];
  if (!fuel) continue;
  const p = parseFloat(prezzo);
  if (!(p > 0.3 && p < 4)) continue; // valori palesemente errati
  const [d, m, y] = (dt ?? '').split(' ')[0].split('/');
  if ((ref - new Date(`${y}-${m}-${d}`)) / 86400000 > MAX_AGE_DAYS) continue;

  // Per ogni distributore tengo il prezzo più basso (di solito il self).
  const st = stations.get(id);
  if (st && (!st.prices[fuel] || p < st.prices[fuel].p)) st.prices[fuel] = { p, self: isSelf === '1', date: `${y}-${m}-${d}` };

  // Medie: benzina e diesel solo self. GPL e metano si erogano quasi sempre col servito: li tengo tutti.
  if (isSelf !== '1' && (fuel === 'benzina' || fuel === 'diesel')) continue;

  (national[fuel] ??= []).push(p);
  const region = impiantoRegione.get(id);
  if (region) ((regions[region] ??= {})[fuel] ??= []).push(p);
}

const summarize = (obj) =>
  Object.fromEntries(Object.entries(obj).map(([fuel, arr]) => [fuel, { price: median(arr), n: arr.length }]));

const out = {
  date: extraction,
  source: 'MIMIT – Osservaprezzi carburanti (open data), mediana prezzi self (benzina, diesel) e self+servito (GPL, metano)',
  national: summarize(national),
  regions: Object.fromEntries(Object.entries(regions).sort().map(([r, f]) => [r, summarize(f)])),
};
await writeFile(new URL('../public/prezzi-carburanti.json', import.meta.url), JSON.stringify(out, null, 1));

console.log(`Prezzi MIMIT del ${out.date}:`);
for (const [fuel, v] of Object.entries(out.national)) console.log(`  ${fuel.padEnd(8)} ${v.price.toFixed(3)} €  (${v.n} impianti)`);
console.log(`  ${Object.keys(out.regions).length} regioni.`);

// Distributori con almeno un prezzo recente. Formato compatto (vedi `fields`).
const FUEL_ORDER = ['benzina', 'diesel', 'gpl', 'metano'];
const list = [...stations.values()].filter((s) => Object.keys(s.prices).length);
const stOut = {
  date: extraction,
  fields: ['lat', 'lon', 'marchio', 'autostradale', 'indirizzo', 'comune', 'prov', ...FUEL_ORDER.map((f) => `${f} [prezzo, self]`)],
  fuels: FUEL_ORDER,
  stations: list.map((s) => [
    +s.lat.toFixed(5), +s.lon.toFixed(5), s.brand, s.motorway ? 1 : 0, s.address, s.comune, s.prov,
    ...FUEL_ORDER.map((f) => (s.prices[f] ? [s.prices[f].p, s.prices[f].self ? 1 : 0] : 0)),
  ]),
};
const json = JSON.stringify(stOut);
await writeFile(new URL('../public/distributori.json', import.meta.url), json);
console.log(`Distributori: ${list.length} (di cui autostradali ${list.filter((s) => s.motorway).length}) → public/distributori.json (${(json.length / 1024).toFixed(0)} KB)`);

function titleCase(s) {
  return String(s ?? '').toLowerCase().replace(/(^|[\s'(./-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\s+/g, ' ').trim();
}

async function download(file) {
  const res = await fetch(BASE + file, { headers: { 'User-Agent': 'Mozilla/5.0 velox-italia' }, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.text();
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(3);
}

// "Valle d'Aosta/Vallée d'Aoste" → "Valle d'Aosta"
function cleanRegion(name) {
  return String(name).split('/')[0].trim();
}
