// Calcolo percorso con Valhalla (server pubblico OSM Germania).
import { normRef } from '../roads.js';
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';

export async function getRoute(from, to, { highways = true, tolls = true } = {}) {
  const body = {
    locations: [
      { lat: from.lat, lon: from.lon },
      { lat: to.lat, lon: to.lon },
    ],
    costing: 'auto',
    costing_options: {
      auto: {
        use_highways: highways ? 1 : 0,
        use_tolls: tolls ? 1 : 0,
        exclude_tolls: !tolls,
      },
    },
    units: 'kilometers',
    language: 'it-IT',
  };

  const res = await fetch(VALHALLA, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || !data.trip) {
    throw new Error(data.error || 'Impossibile calcolare il percorso');
  }

  const leg = data.trip.legs[0];
  const shape = decodePolyline6(leg.shape);

  let tollKm = 0;
  let highwayKm = 0;
  for (const m of leg.maneuvers) {
    if (m.toll) tollKm += m.length;
    if (m.highway) highwayKm += m.length;
  }

  return {
    shape, // [[lat, lon], ...]
    encoded: leg.shape,
    maneuvers: leg.maneuvers,
    km: data.trip.summary.length,
    seconds: data.trip.summary.time,
    tollKm,
    highwayKm,
    hasToll: data.trip.summary.has_toll,
  };
}

// Strade numerate percorse (A1, SS115, SP31…), con il tratto del viaggio in cui si trovano.
// Usa trace_attributes, che dà i nomi di ogni singolo tratto; se non risponde, ricade sulle manovre.
export async function getRoadSegments(route) {
  let parts; // [{ names, length, startIdx, endIdx }]
  try {
    const res = await fetch(VALHALLA.replace('/route', '/trace_attributes'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        encoded_polyline: route.encoded,
        shape_match: 'edge_walk',
        costing: 'auto',
        filters: { attributes: ['edge.names', 'edge.length', 'edge.begin_shape_index', 'edge.end_shape_index'], action: 'include' },
      }),
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    if (!data.edges) throw new Error('trace_attributes senza risultati');
    parts = data.edges.map((e) => ({ names: e.names, length: e.length, startIdx: e.begin_shape_index, endIdx: e.end_shape_index }));
  } catch {
    parts = route.maneuvers.map((m) => ({
      names: [...(m.street_names ?? []), ...(m.begin_street_names ?? [])],
      length: m.length,
      startIdx: m.begin_shape_index,
      endIdx: m.end_shape_index,
    }));
  }

  const roads = [];
  let km = 0;
  for (const p of parts) {
    for (const ref of new Set((p.names ?? []).map(normRef).filter(Boolean))) {
      const last = roads.findLast((r) => r.ref === ref);
      // Tratti della stessa strada separati da meno di 3 km vengono uniti
      // (spesso ponti e gallerie hanno solo il proprio nome, senza la sigla della strada).
      if (last && km - last.toKm < 3) {
        last.toKm = km + p.length;
        last.endIdx = p.endIdx;
      } else {
        roads.push({ ref, fromKm: km, toKm: km + p.length, startIdx: p.startIdx, endIdx: p.endIdx });
      }
    }
    km += p.length;
  }
  return roads.filter((r) => r.toKm - r.fromKm >= 0.2);
}

// Valhalla codifica la geometria come polyline con precisione 1e6.
function decodePolyline6(str) {
  const coords = [];
  let index = 0, lat = 0, lon = 0;
  while (index < str.length) {
    for (const which of [0, 1]) {
      let result = 0, shift = 0, b;
      do {
        b = str.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lon += delta;
    }
    coords.push([lat / 1e6, lon / 1e6]);
  }
  return coords;
}
