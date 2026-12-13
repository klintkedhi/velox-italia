// Funzioni geometriche: distanze e proiezione di un punto su un percorso.
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export function haversine([lat1, lon1], [lat2, lon2]) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Distanza cumulativa (metri) di ogni vertice dall'inizio del percorso.
export function cumulativeDistances(shape) {
  const out = [0];
  for (let i = 1; i < shape.length; i++) out.push(out[i - 1] + haversine(shape[i - 1], shape[i]));
  return out;
}

// Trova il punto del percorso più vicino a `p`.
// Restituisce { dist: metri dal percorso, along: metri dall'inizio, side: 'left' | 'right' }
// (lato rispetto al senso di marcia).
export function projectOnRoute(p, shape, cum) {
  const cosLat = Math.cos(rad(p[0]));
  const toXY = ([lat, lon]) => [rad(lon) * R * cosLat, rad(lat) * R];
  const P = toXY(p);
  let best = { dist: Infinity, along: 0 };

  for (let i = 0; i < shape.length - 1; i++) {
    const A = toXY(shape[i]);
    const B = toXY(shape[i + 1]);
    const dx = B[0] - A[0];
    const dy = B[1] - A[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = A[0] + t * dx;
    const cy = A[1] + t * dy;
    const d = Math.hypot(P[0] - cx, P[1] - cy);
    if (d < best.dist) {
      const cross = dx * (P[1] - A[1]) - dy * (P[0] - A[0]); // > 0: a sinistra del verso di marcia
      best = { dist: d, along: cum[i] + t * (cum[i + 1] - cum[i]), side: cross > 0 ? 'left' : 'right' };
    }
  }
  return best;
}

// Divide il percorso in tratti da ~`chunkKm` e restituisce un bounding box per ciascuno.
export function chunkBboxes(shape, cum, chunkKm = 25, padDeg = 0.003) {
  const boxes = [];
  let box = null;
  let startDist = 0;
  for (let i = 0; i < shape.length; i++) {
    const [lat, lon] = shape[i];
    if (!box) {
      box = [lat, lon, lat, lon];
      startDist = cum[i];
    }
    box[0] = Math.min(box[0], lat);
    box[1] = Math.min(box[1], lon);
    box[2] = Math.max(box[2], lat);
    box[3] = Math.max(box[3], lon);
    if (cum[i] - startDist > chunkKm * 1000) {
      boxes.push(box);
      box = [lat, lon, lat, lon];
      startDist = cum[i];
    }
  }
  if (box) boxes.push(box);
  return boxes.map(([s, w, n, e]) => [s - padDeg, w - padDeg, n + padDeg, e + padDeg]);
}
