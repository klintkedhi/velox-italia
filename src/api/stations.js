// Distributori più economici lungo il percorso, dai dati aperti MIMIT (public/distributori.json,
// generato da `npm run update-prezzi`).
import { chunkBboxes, cumulativeDistances, projectOnRoute } from '../geo.js';

const MAX_DETOUR_M = 1000; // fuori autostrada: distributori entro 1 km dal percorso
const MAX_MOTORWAY_M = 250; // in autostrada: solo aree di servizio a ridosso della carreggiata

let dataPromise = null;
function load() {
  dataPromise ??= fetch(`${import.meta.env?.BASE_URL ?? '/'}distributori.json`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return dataPromise;
}

// fuel: benzina | diesel | gpl | metano
export async function cheapestAlongRoute(route, fuel, limit = 5) {
  const data = await load();
  if (!data) return null;
  const fi = data.fuels.indexOf(fuel);
  if (fi < 0) return { stations: [], date: data.date, unsupported: true };

  const cum = cumulativeDistances(route.shape);
  const boxes = chunkBboxes(route.shape, cum, 25, 0.012);
  const highwayKm = motorwayRanges(route);

  const found = [];
  for (const s of data.stations) {
    const [lat, lon, brand, motorway, address, comune, prov] = s;
    const price = s[7 + fi];
    if (!price) continue;
    if (!boxes.some(([so, w, n, e]) => lat >= so && lat <= n && lon >= w && lon <= e)) continue;

    const { dist, along } = projectOnRoute([lat, lon], route.shape, cum);
    const km = along / 1000;
    const onMotorway = highwayKm.some(([a, b]) => km >= a && km <= b);
    // In autostrada si può fare rifornimento solo nelle aree di servizio; fuori, solo nei distributori stradali.
    if (onMotorway ? !motorway || dist > MAX_MOTORWAY_M : motorway || dist > MAX_DETOUR_M) continue;

    found.push({
      lat, lon, brand, address, comune, prov,
      motorway: !!motorway,
      dir: motorway ? address.match(/dir\.?\s*([\p{L} .'-]+?)(?:\s*-|,|$)/iu)?.[1]?.trim() ?? null : null,
      price: price[0],
      self: !!price[1],
      km,
      detour: Math.round(dist),
    });
  }

  found.sort((a, b) => a.price - b.price || a.detour - b.detour);
  const prices = found.map((s) => s.price);
  return {
    date: data.date,
    count: found.length,
    stations: found.slice(0, limit),
    max: prices.length ? Math.max(...prices) : null,
    median: prices.length ? prices[prices.length >> 1] : null,
  };
}

// Tratti (in km dall'inizio) percorsi in autostrada, dalle manovre di Valhalla.
function motorwayRanges(route) {
  const out = [];
  let km = 0;
  for (const m of route.maneuvers ?? []) {
    if (m.highway) out.push([km, km + m.length]);
    km += m.length;
  }
  return out;
}
