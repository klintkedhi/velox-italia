// Incidenti, cantieri, code e chiusure sul percorso (TomTom Traffic API, Orbis v2),
// più il livello raster del flusso di traffico per la mappa.
import { cumulativeDistances, projectOnRoute } from '../geo.js';

const KEY = import.meta.env?.VITE_TOMTOM_KEY;
const MAX_AREA_KM2 = 9500; // il servizio accetta riquadri fino a 10.000 km²
const NEAR_M = 60;

export const CATEGORIES = {
  accident: { label: 'Incidente', icon: '💥' },
  jam: { label: 'Coda', icon: '🚗' },
  roadWorks: { label: 'Lavori', icon: '🚧' },
  roadClosed: { label: 'Strada chiusa', icon: '⛔' },
  laneClosed: { label: 'Corsia chiusa', icon: '↘️' },
  brokenDownVehicle: { label: 'Veicolo in panne', icon: '🛠️' },
  dangerousConditions: { label: 'Pericolo', icon: '⚠️' },
  fog: { label: 'Nebbia', icon: '🌫️' },
  rain: { label: 'Pioggia', icon: '🌧️' },
  ice: { label: 'Ghiaccio', icon: '🧊' },
  wind: { label: 'Vento', icon: '💨' },
  flooding: { label: 'Allagamento', icon: '🌊' },
  unknown: { label: 'Segnalazione', icon: '❕' },
};

export function trafficFlowLayerUrl() {
  if (!KEY) return null;
  return `https://api.tomtom.com/maps/orbis/traffic/flow/raster/tile/{z}/{x}/{y}?apiVersion=2&key=${KEY}&style=dark&tileSize=256`;
}

export async function incidentsAlongRoute(shape) {
  if (!KEY) return null;
  const cum = cumulativeDistances(shape);
  const boxes = routeBoxes(shape, cum);

  const attributes =
    'incidents(type,geometry(type,coordinates),properties(id,iconCategory,magnitudeOfDelay,events(description,iconCategory),startTime,endTime,from,to,lengthInMeters,delayInSeconds,roadNumbers))';

  const byId = new Map();
  let lastError = null;
  // Al massimo 3 richieste in parallelo.
  for (let i = 0; i < boxes.length; i += 3) {
    const results = await Promise.all(
      boxes.slice(i, i + 3).map(async ([s, w, n, e]) => {
        // bbox nel formato minLon,minLat,maxLon,maxLat
        const url = `https://api.tomtom.com/maps/orbis/traffic/incidents/details?apiVersion=2&key=${KEY}&timeValidity=present&bbox=${w},${s},${e},${n}`;
        try {
          const res = await fetch(url, {
            headers: { Attributes: attributes, 'Accept-Language': 'it-IT' },
            signal: AbortSignal.timeout(20000),
          });
          if (res.status === 401 || res.status === 403) throw new Error('chiave TomTom senza accesso alla Traffic API');
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return (await res.json()).incidents ?? [];
        } catch (err) {
          lastError = err;
          return [];
        }
      })
    );
    for (const list of results) for (const inc of list) byId.set(inc.properties?.id ?? JSON.stringify(inc.geometry.coordinates[0]), inc);
  }
  if (!byId.size && lastError) throw new Error(`Incidenti non disponibili: ${lastError.message}`);

  const out = [];
  for (const inc of byId.values()) {
    const g = inc.geometry;
    const pts = (g.type === 'Point' ? [g.coordinates] : g.coordinates).map(([lon, lat]) => [lat, lon]);
    const projected = pts.map((p) => projectOnRoute(p, shape, cum));
    const near = projected.filter((p) => p.dist <= NEAR_M);
    // Almeno metà della geometria deve stare sul percorso…
    if (near.length < Math.max(1, Math.ceil(pts.length / 2))) continue;
    // …e nella nostra direzione di marcia (esclude la carreggiata opposta).
    if (pts.length > 1) {
      const first = projected[0], last = projected[projected.length - 1];
      if (first.dist <= NEAR_M && last.dist <= NEAR_M && last.along < first.along - 30) continue;
    }

    const p = inc.properties ?? {};
    const cat = CATEGORIES[p.iconCategory] ?? CATEGORIES.unknown;
    out.push({
      id: p.id,
      km: Math.min(...near.map((x) => x.along)) / 1000,
      category: p.iconCategory ?? 'unknown',
      label: cat.label,
      icon: cat.icon,
      magnitude: p.magnitudeOfDelay ?? 'unknown',
      description: [...new Set((p.events ?? []).map((e) => e.description).filter(Boolean))].join(' · '),
      from: p.from ?? null,
      to: p.to ?? null,
      roads: p.roadNumbers ?? [],
      delay: p.delayInSeconds ?? 0,
      length: p.lengthInMeters ?? 0,
      endTime: p.endTime ?? null,
      points: pts,
    });
  }
  return out.sort((a, b) => a.km - b.km);
}

// Riquadri lungo il percorso, ciascuno sotto il limite di area del servizio.
function routeBoxes(shape, cum) {
  const boxes = [];
  let box = null;
  const pad = 0.01;
  const area = ([s, w, n, e]) => (n - s + 2 * pad) * 111 * (e - w + 2 * pad) * 111 * Math.cos(((s + n) / 2) * Math.PI / 180);
  for (let i = 0; i < shape.length; i++) {
    const [lat, lon] = shape[i];
    const next = box ? [Math.min(box[0], lat), Math.min(box[1], lon), Math.max(box[2], lat), Math.max(box[3], lon)] : [lat, lon, lat, lon];
    if (box && area(next) > MAX_AREA_KM2) {
      boxes.push(box);
      box = [lat, lon, lat, lon];
    } else box = next;
  }
  if (box) boxes.push(box);
  return boxes.map(([s, w, n, e]) => [s - pad, w - pad, n + pad, e + pad].map((v) => +v.toFixed(5)));
}
