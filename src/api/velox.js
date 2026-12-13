// Autovelox lungo il percorso.
// Dati da public/velox-italia.json, generato da `npm run update-velox` + `npm run build-data`:
// posizioni OpenStreetMap, limite (anche dedotto dalla strada) e riscontro nel censimento MIT.
import { chunkBboxes, cumulativeDistances, projectOnRoute } from '../geo.js';

// Distanza massima (metri) tra autovelox e percorso per considerarlo "sul tragitto".
const MAX_DIST_M = 40;
// Strade a carreggiate separate, dove si può capire quale senso di marcia controlla il velox.
const DUAL_CARRIAGEWAY = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
const OPPOSITE_MIN_M = 8;

let datasetPromise = null;
function loadDataset() {
  datasetPromise ??= fetch(`${import.meta.env?.BASE_URL ?? '/'}velox-italia.json`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return datasetPromise;
}

export async function getSpeedCameras(shape) {
  const dataset = await loadDataset();
  if (!dataset) throw new Error('Dati autovelox non presenti: esegui npm run update-velox e npm run build-data.');

  const cum = cumulativeDistances(shape);
  const boxes = chunkBboxes(shape, cum);

  const cameras = dataset.cameras
    .filter((c) => boxes.some(([s, w, n, e]) => c.lat >= s && c.lat <= n && c.lon >= w && c.lon <= e))
    .map((c) => {
      const { dist, along, side } = projectOnRoute([c.lat, c.lon], shape, cum);
      return { ...c, dist, side, km: along / 1000, heading: headingAt(shape, cum, along) };
    })
    .filter((c) => c.dist <= MAX_DIST_M)
    .sort((a, b) => a.km - b.km);

  // Carreggiata opposta: su autostrade e superstrade (carreggiate separate) si guida a destra,
  // quindi un velox a sinistra del percorso e a più di qualche metro controlla l'altro senso di marcia.
  // Verificato sui dati: i velox della propria carreggiata sono sulla strada (0 m) o a destra (6-10 m),
  // quelli dell'altra sempre a sinistra (10-23 m). Il tag OSM "direction" non è usato: in Italia
  // viene compilato con convenzioni diverse (verso del traffico o verso della telecamera).
  const opposite = cameras.filter((c) => DUAL_CARRIAGEWAY.has(c.highway) && c.side === 'left' && c.dist > OPPOSITE_MIN_M);
  const kept = cameras.filter((c) => !opposite.includes(c));
  cameras.length = 0;
  cameras.push(...kept);

  // Quota del percorso che ricade in zone per cui i dati OSM sono già stati scaricati.
  let covered = 1;
  if (dataset.coverage) {
    const inside = shape.filter(([lat, lon]) => dataset.coverage.some(([s, w, n, e]) => lat >= s && lat < n && lon >= w && lon < e)).length;
    covered = inside / shape.length;
  }

  return { cameras, updated: dataset.generated ?? null, covered, oppositeCount: opposite.length };
}

// Direzione di marcia (gradi da nord, in senso orario) nel punto a `along` metri dall'inizio:
// serve per aprire Street View già orientato come lo vede chi guida.
function headingAt(shape, cum, along) {
  const at = (m) => {
    let i = cum.findIndex((d) => d >= m);
    if (i <= 0) i = i === 0 ? 1 : cum.length - 1;
    const t = (m - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    const [a, b] = [shape[i - 1], shape[i]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const total = cum.at(-1);
  const [lat1, lon1] = at(Math.max(0, along - 40));
  const [lat2, lon2] = at(Math.min(total, along + 40));
  const toRad = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * toRad) * Math.cos(lat2 * toRad);
  const x = Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) - Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos((lon2 - lon1) * toRad);
  return Math.round(((Math.atan2(y, x) / toRad) + 360) % 360);
}
