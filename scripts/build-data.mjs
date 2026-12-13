// Costruisce i dati dell'app unendo:
//   - censimento MIT dei dispositivi       src/data/censimentovelox.csv
//   - autovelox + strade da OpenStreetMap  data/cache/osm/*.json   (npm run update-velox)
//   - confini comuni e province (openpolis) data/cache/*.geojson   (scaricati se mancano)
//
// Output in public/:
//   velox-italia.json      autovelox con limite (anche dedotto), strada, comune e riscontro nel censimento
//   comuni-censiti.json    comuni con dispositivi censiti (confini semplificati)
//   province.json          confini provinciali semplificati
//   dispositivi-strade.json dispositivi del censimento con strada/km nelle note (Tutor, Province, ANAS…)
//
// Uso: npm run build-data
import { readFile, writeFile, mkdir, readdir, access } from 'node:fs/promises';
import { normRef } from '../src/roads.js'; // stessa normalizzazione usata dall'app (SP04 → SP4)

const root = new URL('../', import.meta.url);
const CSV = new URL('src/data/censimentovelox.csv', root);
const CACHE = new URL('data/cache/', root);
const OSM_DIR = new URL('osm/', CACHE);
const PUB = new URL('public/', root);
const OPENPOLIS = 'https://raw.githubusercontent.com/openpolis/geojson-italy/master/geojson/';

const STOPWORDS = new Set(['polizia', 'locale', 'municipale', 'comune', 'comando', 'servizio', 'unione', 'corpo', 'ufficio', 'citta', 'pl', 'di', 'del', 'della', 'dei', 'comuni', 'nord', 'sud', 'est', 'ovest', 'valle', 'monte', 'san', 'santa',
  // parole frequenti nelle note stradali che sono anche nomi di comuni
  'ponte', 'porto', 'piano', 'castello', 'autostrada', 'tratta', 'direzione', 'strada', 'statale', 'provinciale', 'variante', 'svincolo', 'casello', 'raccordo', 'tangenziale', 'galleria', 'viadotto', 'innesto', 'uscita', 'bivio', 'stazione', 'mare', 'lago']);
const RANK = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, unclassified: 1, residential: 1, road: 1, living_street: 0, service: 0, motorway_link: 0, trunk_link: 0, primary_link: 0, secondary_link: 0, tertiary_link: 0 };

const exists = (u) => access(u).then(() => true, () => false);

// =====================================================================
// 1. Confini comunali e provinciali
// =====================================================================
const comuniGeo = await cachedJson('comuni.geojson', 'limits_IT_municipalities.geojson');
const provGeo = await cachedJson('province.geojson', 'limits_IT_provinces.geojson');

const comuni = comuniGeo.features.map((f) => {
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  return {
    code: f.properties.com_catasto_code,
    name: f.properties.name,
    prov: f.properties.prov_acr,
    provName: f.properties.prov_name,
    polys,
    bbox: bboxOf(polys),
  };
});
const comuneByCode = new Map(comuni.map((c) => [c.code, c]));

// Indice dei nomi dei comuni per dedurre il comune dal nome dell'ente.
const comuniByName = new Map();
for (const c of comuni) {
  // Anche le singole parti dei nomi bilingui: "Bressanone/Brixen".
  for (const k of new Set([c.name, ...c.name.split("/")].map(norm))) comuniByName.set(k, [...(comuniByName.get(k) ?? []), c]);
}
// Nomi di provincia (anche le denominazioni composte, es. "Pesaro e Urbino") → sigla.
const provByName = new Map();
for (const f of provGeo.features) {
  const p = f.properties;
  provByName.set(norm(p.prov_name), p.prov_acr);
  for (const part of p.prov_name.split(/\s*(?:-|\/|\be\b)\s*/)) if (part.length > 3) provByName.set(norm(part), p.prov_acr);
}
console.log(`Confini: ${comuni.length} comuni, ${provGeo.features.length} province.`);

// =====================================================================
// 2. Censimento
// =====================================================================
const rows = parseCsv((await readFile(CSV, 'utf8')).replace(/^﻿/, ''));
const header = rows.shift();
const col = Object.fromEntries(header.map((h, i) => [h, i]));
for (const k of ['Denominazione', 'Codice Catastale', 'Tipo', 'Marca', 'Modello', 'Versione', 'Matricola', 'Note'])
  if (!(k in col)) throw new Error(`Colonna mancante nel CSV: ${k}`);

const devices = [];
const seen = new Set();
const stats = { codice: 0, nome: 0, provincia: 0, stradale: 0, sconosciuto: 0, duplicati: 0 };
const unresolved = new Map();

for (const r of rows) {
  const get = (k) => clean(r[col[k]]);
  const ente = get('Denominazione');
  const codeField = get('Codice Catastale');
  const marca = get('Marca');
  const modello = get('Modello');
  const matricola = get('Matricola');
  const note = get('Note');

  const scope = resolveScope(ente, codeField);
  stats[scope.via]++;
  if (scope.via === 'sconosciuto') unresolved.set(`${codeField} | ${ente}`, (unresolved.get(`${codeField} | ${ente}`) ?? 0) + 1);

  const roads = parseRoads(note);
  // Lo stesso dispositivo può essere comunicato più volte; le note diverse (tratte diverse) restano distinte.
  const key = [scope.key, marca, modello, matricola, note].join('|').toLowerCase();
  if (seen.has(key)) { stats.duplicati++; continue; }
  seen.add(key);

  devices.push({
    ente,
    scope, // { kind: 'comune'|'provincia'|'stradale'|'sconosciuto', codes?, prov? }
    tipo: classify(get('Tipo'), `${modello} ${get('Versione')}`),
    marca,
    modello,
    matricola,
    decreto: [get('Decreto'), get('Data Decreto')].filter(Boolean).join(' del '),
    ultima: get('Data Ultima Comunicazione').split(' ')[0],
    note,
    roads, // [{ ref, km, kmTo, dir }]
    // Province in cui si trova il dispositivo: dall'ente o, per la Polizia Stradale, dalle località nelle note.
    provs: scope.prov ? [scope.prov]
      : scope.codes ? [...new Set(scope.codes.map((c) => comuneByCode.get(c).prov))]
      : provincesInText(note),
  });
}
console.log(`Censimento: ${rows.length} righe → ${devices.length} dispositivi.`);
console.log(`  ente individuato da codice: ${stats.codice}, da nome: ${stats.nome}, provincia: ${stats.provincia}, stradale: ${stats.stradale}, non individuato: ${stats.sconosciuto}`);
if (unresolved.size) console.log('  non individuati:', [...unresolved.keys()].slice(0, 15).join(' ; '));

// Indici per il collegamento con OSM.
const byComune = new Map(); // codice catastale -> dispositivi
const byRoad = new Map(); // ref strada -> dispositivi con quella strada nelle note
for (const d of devices) {
  for (const code of d.scope.codes ?? []) byComune.set(code, [...(byComune.get(code) ?? []), d]);
  for (const r of d.roads) byRoad.set(r.ref, [...(byRoad.get(r.ref) ?? []), d]);
}

// =====================================================================
// 3. Autovelox OSM + strada più vicina
// =====================================================================
const coverage = []; // [s, w, n, e] dei riquadri OSM scaricati
const nodes = new Map();
const ways = new Map();
if (await exists(OSM_DIR)) {
  for (const f of await readdir(OSM_DIR)) {
    if (!f.endsWith('.json')) continue;
    // Zone coperte: il nome del file contiene l'angolo sud-ovest del riquadro 2°×2°.
    const m = f.match(/^tile_([d.]+)_([d.]+).json$/);
    if (m) coverage.push([+m[1], +m[2], Math.min(+m[1] + 2, 47.1), Math.min(+m[2] + 2, 18.6)]);
    for (const el of JSON.parse(await readFile(new URL(f, OSM_DIR), 'utf8'))) {
      if (el.type === 'node') nodes.set(el.id, el);
      else if (el.type === 'way' && el.geometry) ways.set(el.id, el);
    }
  }
}
console.log(`OSM: ${nodes.size} autovelox, ${ways.size} strade vicine.`);

// Griglia spaziale per trovare rapidamente le strade vicine.
const CELL = 0.01;
const grid = new Map();
for (const w of ways.values()) {
  const [s, wst, n, e] = [
    Math.min(...w.geometry.map((p) => p.lat)), Math.min(...w.geometry.map((p) => p.lon)),
    Math.max(...w.geometry.map((p) => p.lat)), Math.max(...w.geometry.map((p) => p.lon)),
  ];
  for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++)
    for (let x = Math.floor(wst / CELL); x <= Math.floor(e / CELL); x++) {
      const k = `${y}:${x}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(w);
    }
}

const cameras = [];
const limitStats = { velox: 0, strada: 0, stimato: 0, ignoto: 0 };
const matchStats = { strada: 0, comune: 0, nessuno: 0 };
for (const n of nodes.values()) {
  const comune = findComune(n.lat, n.lon);
  if (!comune) continue; // fuori dall'Italia (o in mare)

  const way = nearestWay(n.lat, n.lon);
  const wt = way?.tags ?? {};
  const limit = inferLimit(n.tags ?? {}, wt);
  limitStats[limit.source]++;

  const ref = normRef(wt.ref?.split(';')[0]);
  const census = matchCensus(comune, ref);
  matchStats[census.match]++;

  cameras.push({
    id: n.id,
    lat: +n.lat.toFixed(6),
    lon: +n.lon.toFixed(6),
    limit: limit.value,
    limitSource: limit.source, // velox | strada | stimato | ignoto
    name: n.tags?.name ?? null,
    road: ref,
    roadName: wt.name ?? null,
    highway: wt.highway ?? null,
    direction: n.tags?.direction ?? null,
    comune: comune.code,
    comuneName: `${comune.name} (${comune.prov})`,
    census: census.match, // strada | comune | nessuno
    censusDevices: census.devices,
  });
}
console.log(`Autovelox in Italia: ${cameras.length}`);
console.log(`  limite: dal velox ${limitStats.velox}, dalla strada ${limitStats.strada}, stimato dal tipo di strada ${limitStats.stimato}, ignoto ${limitStats.ignoto}`);
console.log(`  censimento: stessa strada ${matchStats.strada}, stesso comune ${matchStats.comune}, nessun riscontro ${matchStats.nessuno}`);

// =====================================================================
// 4. Output
// =====================================================================
await mkdir(PUB, { recursive: true });
const generated = new Date().toISOString();
function short(d) {
  return { ente: d.ente, tipo: d.tipo, marca: d.marca, modello: d.modello, matricola: d.matricola, decreto: d.decreto, ultima: d.ultima };
}

if (cameras.length) {
  await writeJson('velox-italia.json', { generated, source: '© OpenStreetMap contributors (ODbL); Censimento MIT', coverage, cameras });
}

const comuniOut = [];
for (const [code, list] of byComune) {
  const c = comuneByCode.get(code);
  if (!c) continue;
  comuniOut.push({
    code, name: c.name, prov: c.prov,
    enti: [...new Set(list.map((d) => d.ente))],
    devices: list.map(short),
    bbox: c.bbox.map((v) => +v.toFixed(3)),
    polys: c.polys.map((p) => latLon(simplify(p[0], 0.003), 3)),
  });
}
await writeJson('comuni-censiti.json', { generated, comuni: comuniOut });

await writeJson('province.json', {
  generated,
  province: provGeo.features.map((f) => {
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    // Scarto le isole minuscole: il percorso in auto non le attraversa.
    const rings = polys.map((p) => latLon(simplify(p[0], 0.01), 2)).sort((a, b) => b.length - a.length);
    const kept = rings.filter((r, i) => i === 0 || r.length >= 8);
    return { prov: f.properties.prov_acr, name: f.properties.prov_name, bbox: bboxOf(polys).map((v) => +v.toFixed(3)), polys: kept };
  }),
});

const roadDevices = devices
  .filter((d) => d.roads.length)
  .map((d) => ({
    ...short(d),
    kind: d.scope.kind,
    provs: d.provs,
    roads: d.roads,
    note: d.note,
  }));
await writeJson('dispositivi-strade.json', { generated, devices: roadDevices });
console.log(`Dispositivi con strada/km nelle note: ${roadDevices.length}`);

// =====================================================================
// Funzioni
// =====================================================================
async function cachedJson(file, remote) {
  const u = new URL(file, CACHE);
  if (!(await exists(u))) {
    console.log(`Scarico ${remote}…`);
    await mkdir(CACHE, { recursive: true });
    const res = await fetch(OPENPOLIS + remote, { headers: { 'User-Agent': 'velox-italia-builder/1.0' } });
    if (!res.ok) throw new Error(`Download ${remote} fallito: HTTP ${res.status}`);
    await writeFile(u, Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(await readFile(u, 'utf8'));
}

async function writeJson(name, data) {
  const s = JSON.stringify(data);
  await writeFile(new URL(name, PUB), s);
  console.log(`→ public/${name} (${(s.length / 1024).toFixed(0)} KB)`);
}

// Capisce a chi appartiene il dispositivo: comune/i, provincia o Polizia Stradale.
function resolveScope(ente, codeField) {
  const text = `${ente} ${codeField}`;
  const n = norm(text);

  if (/\bpolizia stradale\b|\banas\b|\bautostrad/.test(n) && !/\bpolizia (locale|municipale)\b/.test(n))
    return { kind: 'stradale', via: 'stradale', key: 'stradale' };

  const provMatch = n.match(/\b(?:provincia|provinciale|citta metropolitana)(?: di)? ([a-z' ]+)/);
  if (provMatch && !/\bpolizia (locale|municipale)\b/.test(n)) {
    const words = provMatch[1].trim().split(' ');
    for (let len = Math.min(words.length, 4); len > 0; len--) {
      const prov = provByName.get(words.slice(0, len).join(' '));
      if (prov) return { kind: 'provincia', prov, via: 'provincia', key: `prov:${prov}` };
    }
  }

  // Codici catastali presenti nei campi (anche sporchi: "C_G920", "A809;", "B819 , I802").
  const codes = [...text.toUpperCase().matchAll(/(?:^|[^A-Z0-9])([A-Z]\d{3})(?=$|[^A-Z0-9])/g)]
    .map((m) => m[1])
    .filter((c) => comuneByCode.has(c));
  if (codes.length) return { kind: 'comune', codes: [...new Set(codes)], via: 'codice', key: codes.join(',') };

  // Altrimenti cerco il nome di un comune nel nome dell'ente (match più lungo).
  const words = n.split(' ');
  for (let len = Math.min(words.length, 6); len > 0; len--) {
    for (let i = 0; i + len <= words.length; i++) {
      const cand = words.slice(i, i + len).join(' ');
      if (STOPWORDS.has(cand)) continue;
      const hits = comuniByName.get(cand);
      if (hits?.length === 1) return { kind: 'comune', codes: [hits[0].code], via: 'nome', key: hits[0].code };
    }
  }
  return { kind: 'sconosciuto', via: 'sconosciuto', key: `?${n}` };
}

// Province delle località citate in un testo ("TRATTA ROVIGO SUD … OCCHIOBELLO" → RO).
function provincesInText(text) {
  // Il nome dell'autostrada ("MILANO - ROMA - NAPOLI") non indica dove si trova il tratto:
  // se c'è "TRATTA" considero solo le località che seguono.
  const t = /\btratta\b/i.test(text) ? text.split(/\btratta\b/i).slice(1).join(' ') : text;
  const words = norm(t).split(' ');
  const provs = new Set();
  for (let i = 0; i < words.length; i++) {
    for (let len = Math.min(5, words.length - i); len > 0; len--) {
      const cand = words.slice(i, i + len).join(' ');
      if (cand.length < 4 || STOPWORDS.has(cand)) continue;
      const hits = comuniByName.get(cand);
      if (hits?.length === 1) { provs.add(hits[0].prov); i += len - 1; break; }
    }
  }
  return [...provs];
}

// Estrae strade e progressive km dalle note: "SS 10 KM 108+833", "SS145 VAR 0+072 … 4+950 DIR SUD".
function parseRoads(note) {
  if (!note) return [];
  const out = [];
  const re = /\b(A|SS|SP|SR|SRT|SPR|SGC|RA|T)\s*\.?\s*(\d{1,3})(?:\s*(BIS|TER|VAR|RACC)\b)?/gi; // "dir" non è un suffisso: nelle note significa quasi sempre "direzione"
  const kmAll = [...note.matchAll(/(?:\bkm\.?\s*|\b)(\d{1,4})\s*[+]\s*(\d{1,3})\b|\bkm\.?\s*(\d{1,4})(?:[.,](\d{1,3}))?/gi)].map((m) =>
    m[1] != null ? +m[1] + +m[2].padEnd(3, '0') / 1000 : +m[3] + (m[4] ? +m[4].padEnd(3, '0') / 1000 : 0)
  );
  const dir = note.match(/\bdir(?:ezione|\.)?\s+(nord|sud|est|ovest|[a-zàèéìòù' ]{3,30}?)(?:\s*$|[,;)])/i)?.[1] ?? null;
  const refs = new Set();
  for (const m of note.matchAll(re)) {
    const ref = normRef(`${m[1]}${m[2]}${m[3] ?? ''}`);
    if (ref && !refs.has(ref)) refs.add(ref);
  }
  for (const ref of refs) {
    out.push({
      ref,
      km: kmAll.length ? +kmAll[0].toFixed(3) : null,
      kmTo: kmAll.length > 1 ? +kmAll[kmAll.length - 1].toFixed(3) : null,
      dir: dir ? dir.trim().toUpperCase() : null,
    });
  }
  return out;
}


function inferLimit(camTags, wayTags) {
  const fromCam = parseSpeed(camTags.maxspeed);
  if (fromCam) return { value: fromCam, source: 'velox' };
  const fromWay = parseSpeed(wayTags.maxspeed) ?? parseSpeed(wayTags['maxspeed:forward']) ?? parseSpeed(wayTags['maxspeed:backward']);
  if (fromWay) return { value: fromWay, source: 'strada' };
  const zone = parseSpeed(wayTags['source:maxspeed'] ?? wayTags['maxspeed:type']);
  if (zone) return { value: zone, source: 'strada' };

  // Limiti generali del Codice della Strada (art. 142) in base al tipo di strada.
  const h = wayTags.highway;
  const urbanName = /^(via|viale|corso|piazza|piazzale|largo|vicolo|lungomare|lungo)\b/i.test(wayTags.name ?? '');
  let v = null;
  if (h === 'motorway') v = 130;
  else if (h === 'trunk') v = wayTags.motorroad === 'yes' ? 110 : 90;
  else if (['primary', 'secondary', 'tertiary', 'unclassified', 'road'].includes(h)) v = urbanName ? 50 : 90;
  else if (['residential', 'service'].includes(h)) v = 50;
  else if (h === 'living_street') v = 30;
  return v ? { value: v, source: 'stimato' } : { value: null, source: 'ignoto' };
}

function parseSpeed(v) {
  if (!v) return null;
  const zones = { 'IT:urban': 50, 'IT:rural': 90, 'IT:trunk': 110, 'IT:motorway': 130, 'IT:zone30': 30 };
  if (zones[v]) return zones[v];
  const n = parseInt(v, 10);
  if (!n || n < 5 || n > 150) return null;
  return /mph/.test(v) ? Math.round(n * 1.609) : n;
}

function matchCensus(comune, ref) {
  // 1. Stessa strada, con un ente compatibile (Polizia Stradale, la Provincia o il Comune del velox).
  if (ref) {
    const list = (byRoad.get(ref) ?? []).filter(
      (d) => d.scope.kind === 'stradale' || (d.scope.kind === 'provincia' && d.scope.prov === comune.prov) || d.scope.codes?.includes(comune.code)
    );
    if (list.length) return { match: 'strada', devices: list.slice(0, 8).map(short) };
  }
  // 2. Il comune in cui si trova il velox ha dispositivi censiti.
  const list = byComune.get(comune.code);
  if (list?.length) return { match: 'comune', devices: list.slice(0, 8).map(short) };
  return { match: 'nessuno', devices: [] };
}

function findComune(lat, lon) {
  return comuni.find(
    (c) => lat >= c.bbox[0] && lat <= c.bbox[2] && lon >= c.bbox[1] && lon <= c.bbox[3] && c.polys.some((p) => inPolygon([lon, lat], p))
  );
}

function nearestWay(lat, lon) {
  const cy = Math.floor(lat / CELL), cx = Math.floor(lon / CELL);
  const k = Math.cos((lat * Math.PI) / 180);
  let best = null, bestD = Infinity;
  for (let y = cy - 1; y <= cy + 1; y++)
    for (let x = cx - 1; x <= cx + 1; x++)
      for (const w of grid.get(`${y}:${x}`) ?? []) {
        const g = w.geometry;
        for (let i = 0; i < g.length - 1; i++) {
          const d = segDist(lon * k, lat, g[i].lon * k, g[i].lat, g[i + 1].lon * k, g[i + 1].lat);
          // A parità di distanza preferisco strade più importanti.
          const score = d - RANK[w.tags.highway] * 1e-6;
          if (score < bestD) { bestD = score; best = w; }
        }
      }
  return best;
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function classify(tipo, extra) {
  const t = `${tipo} ${extra}`.toLowerCase();
  if (/media|tutor|vergilius|sicve|celeritas/.test(t)) return 'velocità media';
  if (/fiss/.test(t) && !/mobil/.test(t)) return 'fisso';
  if (/mobil|portatil|telelaser|trucam|truspeed|ultralyte|velomatic|lasercam/.test(t)) return 'mobile';
  if (/istantanea/.test(t)) return 'istantaneo';
  return 'non specificato';
}

function norm(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[_;,.()\-/"]+/g, ' ').replace(/'/g, "'").replace(/\s+/g, ' ').trim();
}
function clean(s) {
  const v = String(s ?? '').replace(/\s+/g, ' ').trim();
  return /^(non presente|non applicabile|nd|n\.d\.|-|'-)$/i.test(v) ? '' : v;
}

function parseCsv(text) {
  const out = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v !== '')) out.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((v) => v !== '')) out.push(row);
  return out;
}

function bboxOf(polys) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const p of polys) for (const [x, y] of p[0]) {
    if (y < s) s = y; if (y > n) n = y; if (x < w) w = x; if (x > e) e = x;
  }
  return [s, w, n, e];
}

function inPolygon(pt, poly) {
  return inRing(pt, poly[0]) && !poly.slice(1).some((h) => inRing(pt, h));
}
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function latLon(ring, d) {
  return ring.map(([x, y]) => [+y.toFixed(d), +x.toFixed(d)]);
}

function simplify(points, tol) {
  if (points.length < 5) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      // Anello chiuso (primo punto = ultimo): uso la distanza dal punto.
      const d = len
        ? Math.abs(dy * points[i][0] - dx * points[i][1] + bx * ay - by * ax) / len
        : Math.hypot(points[i][0] - ax, points[i][1] - ay);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = points.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : points;
}
