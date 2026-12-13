// Censimento MIT dei dispositivi di rilevamento velocità.
// Dati preparati da `npm run build-data` in public/:
//   comuni-censiti.json     comuni con dispositivi censiti (confini semplificati)
//   province.json           confini provinciali semplificati
//   dispositivi-strade.json dispositivi con strada/km nelle note (Tutor, Province, ANAS, Comuni)
import { cumulativeDistances } from '../geo.js';
import { getRoadSegments } from './route.js';

const BASE = import.meta.env?.BASE_URL ?? '/';
const cache = {};
function load(file) {
  cache[file] ??= fetch(BASE + file)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return cache[file];
}

export async function loadCensus() {
  const d = await load('comuni-censiti.json');
  if (!d) return null;
  d.byCode ??= new Map(d.comuni.map((c) => [c.code, c]));
  return d;
}

// Punti del percorso ogni `stepM` metri, con la distanza dall'inizio.
function samplePoints(shape, stepM = 300) {
  const cum = cumulativeDistances(shape);
  const out = [{ p: shape[0], along: 0, idx: 0 }];
  let next = stepM;
  for (let i = 1; i < shape.length; i++) {
    while (cum[i] >= next) {
      const t = (next - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      const [a, b] = [shape[i - 1], shape[i]];
      out.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], along: next, idx: i });
      next += stepM;
    }
  }
  out.push({ p: shape.at(-1), along: cum.at(-1), idx: shape.length - 1 });
  return out;
}

// I poligoni sono salvati come [lat, lon].
function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i], [yj, xj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inArea = (a, [lat, lon]) =>
  lat >= a.bbox[0] && lat <= a.bbox[2] && lon >= a.bbox[1] && lon <= a.bbox[3] && a.polys.some((r) => inRing(lat, lon, r));

// Comuni censiti attraversati dal percorso, ordinati per km di ingresso.
export async function comuniAlongRoute(shape) {
  const census = await loadCensus();
  if (!census) return null;
  const samples = samplePoints(shape);
  const out = [];
  for (const c of census.comuni) {
    const hit = samples.find((s) => inArea(c, s.p));
    if (hit) out.push({ ...c, km: hit.along / 1000 });
  }
  return out.sort((a, b) => a.km - b.km);
}

// Dispositivi censiti che si trovano sulle strade numerate percorse (es. Tutor A1, velox Provincia su SP31).
// Un dispositivo è considerato sul percorso se la strada coincide e la sua provincia è tra quelle
// attraversate in quel tratto; se la provincia non è nota viene incluso come "tratto non verificato".
export async function roadDevicesAlongRoute(route) {
  const [prov, data, segments] = await Promise.all([load('province.json'), load('dispositivi-strade.json'), getRoadSegments(route)]);
  if (!data) return null;

  const byRef = new Map();
  for (const d of data.devices) for (const r of d.roads) byRef.set(r.ref, [...(byRef.get(r.ref) ?? []), { d, r }]);

  const samples = samplePoints(route.shape, 300);
  const out = [];
  for (const seg of segments) {
    const list = byRef.get(seg.ref);
    if (!list) continue;

    // Province attraversate in questo tratto di strada.
    const provs = new Set();
    if (prov) {
      for (const s of samples) {
        if (s.idx < seg.startIdx || s.idx > seg.endIdx + 1) continue;
        const p = prov.province.find((pr) => inArea(pr, s.p));
        if (p) provs.add(p.prov);
      }
    }

    // Raggruppo i dispositivi identici sulla stessa tratta (es. le due porte di un Tutor).
    const groups = new Map();
    for (const { d, r } of list) {
      const known = d.provs?.length > 0;
      if (known && provs.size && !d.provs.some((p) => provs.has(p))) continue;
      const key = [d.ente, d.tipo, r.km, r.kmTo, r.dir].join('|');
      const g = groups.get(key);
      if (g) g.count++;
      else groups.set(key, { ...d, road: r, count: 1, verified: known && provs.size > 0 });
    }
    const items = [...groups.values()].sort((a, b) => b.verified - a.verified || (a.road.km ?? 0) - (b.road.km ?? 0));

    if (items.length) out.push({ ...seg, provs: [...provs], devices: items });
  }
  return out;
}
