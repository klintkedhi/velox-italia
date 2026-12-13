// TomTom Routing API (piano gratuito): tempo di percorrenza con il traffico attuale
// e limiti di velocità lungo il percorso.
// La chiave va in .env.local:  VITE_TOMTOM_KEY=la_tua_chiave
// Attenzione: in un'app solo frontend la chiave è visibile nel browser.
// Limitala ai tuoi domini dal pannello TomTom.
const KEY = import.meta.env?.VITE_TOMTOM_KEY;

export const tomtomEnabled = () => Boolean(KEY);

// Tempi e limiti calcolati da TomTom SUL NOSTRO PERCORSO (quello di Valhalla): invio i punti
// del tracciato e TomTom lo ricostruisce (reconstructionMode=track), così durata, velocità media,
// traffico e limiti si riferiscono esattamente alla strada mostrata in mappa.
export async function getTraffic(route) {
  if (!KEY) return null;
  const params = new URLSearchParams({
    key: KEY,
    traffic: 'true',
    travelMode: 'car',
    computeTravelTimeFor: 'all',
    reconstructionMode: 'track',
    language: 'it-IT',
  });
  params.append('sectionType', 'speedLimit');
  params.append('sectionType', 'traffic');

  // Un punto ogni ~150 m basta per ricostruire fedelmente il tracciato.
  const pts = [];
  let last = null;
  route.shape.forEach((p, i) => {
    const isEnd = i === route.shape.length - 1;
    if (!last || isEnd || distM(last, p) >= 150) {
      pts.push({ latitude: p[0], longitude: p[1] });
      last = p;
    }
  });
  const [a, b] = [route.shape[0], route.shape.at(-1)];

  const url = `https://api.tomtom.com/routing/1/calculateRoute/${a[0]},${a[1]}:${b[0]},${b[1]}/json?${params}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ supportingPoints: pts }),
    signal: AbortSignal.timeout(25000),
  });
  if (res.status === 403 || res.status === 401) throw new Error('Chiave TomTom non valida o limite giornaliero raggiunto');
  if (!res.ok) throw new Error(`TomTom non disponibile (HTTP ${res.status})`);
  const data = await res.json();
  const tt = data.routes?.[0];
  if (!tt) throw new Error('TomTom: nessun percorso');

  const s = tt.summary;
  const points = tt.legs.flatMap((l) => l.points.map((p) => [p.latitude, p.longitude]));
  const speedLimits = (tt.sections ?? [])
    .filter((x) => x.sectionType === 'SPEED_LIMIT' && x.maxSpeedLimitInKmh)
    .map((x) => ({ start: x.startPointIndex, end: x.endPointIndex, kmh: x.maxSpeedLimitInKmh }));
  const jams = (tt.sections ?? [])
    .filter((x) => x.sectionType === 'TRAFFIC')
    .map((x) => ({ start: x.startPointIndex, end: x.endPointIndex, delay: x.delayInSeconds ?? 0, category: x.simpleCategory }));

  return {
    km: s.lengthInMeters / 1000,
    seconds: s.travelTimeInSeconds,
    delay: s.trafficDelayInSeconds ?? 0,
    noTraffic: s.noTrafficTravelTimeInSeconds ?? null,
    historic: s.historicTrafficTravelTimeInSeconds ?? null,
    points,
    speedLimits,
    jams,
  };
}

function distM([lat1, lon1], [lat2, lon2]) {
  const k = Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot((lon2 - lon1) * k, lat2 - lat1) * 111320;
}

// Limite TomTom nel punto più vicino a [lat, lon] (entro maxM metri dal percorso TomTom).
export function speedLimitAt(traffic, [lat, lon], maxM = 40) {
  if (!traffic?.speedLimits.length) return null;
  const k = Math.cos((lat * Math.PI) / 180);
  const P = traffic.points;
  let best = -1, bestD = Infinity;
  for (let i = 0; i < P.length - 1; i++) {
    const [ay, ax] = P[i], [by, bx] = P[i + 1];
    const dx = (bx - ax) * k, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, (((lon - ax) * k) * dx + (lat - ay) * dy) / l2)) : 0;
    const d = Math.hypot((lon - ax) * k - t * dx, lat - ay - t * dy) * 111320;
    if (d < bestD) { bestD = d; best = i; }
  }
  if (bestD > maxM) return null;
  return traffic.speedLimits.find((s) => best >= s.start && best <= s.end)?.kmh ?? null;
}
