import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';

import { searchPlaces } from './api/geocode.js';
import { getRoute } from './api/route.js';
import { getSpeedCameras } from './api/velox.js';
import { comuniAlongRoute, roadDevicesAlongRoute } from './api/census.js';
import { VEHICLES, FUELS, TOLL_EUR_PER_KM } from './data/vehicles.js';
import { computeCosts, eur, num, duration } from './costs.js';
import { roadLabel } from './roads.js';
import { getTraffic, speedLimitAt, tomtomEnabled } from './api/traffic.js';
import { incidentsAlongRoute, trafficFlowLayerUrl } from './api/incidents.js';
import { cheapestAlongRoute } from './api/stations.js';

const $ = (id) => document.getElementById(id);

// ---------- Impostazioni salvate (solo comodità, sul browser) ----------
const SETTINGS_KEY = 'velox-italia-settings';
const settings = {
  version: 2,
  vehicleId: 'panda',
  fuel: 'benzina',
  consumption: null, // null = automatico (dal modello e dal carburante)
  priceOverride: {}, // carburante → prezzo inserito a mano; assente = automatico (MIMIT)
  tollRate: TOLL_EUR_PER_KM,
};
try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  if (saved.version === 2) Object.assign(settings, saved);
} catch {}
const saveSettings = () => {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
};

// ---------- Mappa ----------
const map = L.map('map', { zoomControl: false }).setView([42.5, 12.5], 6);
L.control.zoom({ position: 'bottomright' }).addTo(map);
// Sfondo: MapTiler (chiave in .env.local), altrimenti CARTO.
const CARTO = () =>
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO',
    maxZoom: 19,
  });
const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY;
let baseLayer;
if (MAPTILER_KEY) {
  baseLayer = L.tileLayer(`https://api.maptiler.com/maps/dataviz-dark/256/{z}/{x}/{y}{r}.png?key=${MAPTILER_KEY}`, {
    attribution: '&copy; <a href="https://www.maptiler.com/copyright/" target="_blank">MapTiler</a> &copy; OpenStreetMap',
    maxZoom: 19,
  });
  // Se la chiave non è valida o il limite è esaurito, torno a CARTO.
  let errors = 0;
  baseLayer.on('tileerror', () => {
    if (++errors === 4) {
      console.warn('MapTiler non disponibile: uso CARTO');
      map.removeLayer(baseLayer);
      baseLayer = CARTO().addTo(map);
      baseLayer.bringToBack();
    }
  });
} else {
  baseLayer = CARTO();
}
baseLayer.addTo(map);

const censusLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const stationLayer = L.layerGroup().addTo(map);
const incidentLayer = L.layerGroup().addTo(map);
const veloxLayer = L.layerGroup().addTo(map);

// Livello del traffico in tempo reale (TomTom), attivabile con un pulsante sulla mappa.
const flowUrl = trafficFlowLayerUrl();
if (flowUrl) {
  const flowLayer = L.tileLayer(flowUrl, { opacity: 0.85, maxZoom: 19, attribution: 'Traffico &copy; TomTom' });
  const TrafficToggle = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const btn = L.DomUtil.create('button', 'map-toggle');
      btn.type = 'button';
      btn.innerHTML = '🚦 Traffico';
      L.DomEvent.disableClickPropagation(btn);
      btn.addEventListener('click', () => {
        const on = map.hasLayer(flowLayer);
        if (on) map.removeLayer(flowLayer);
        else flowLayer.addTo(map);
        btn.classList.toggle('on', !on);
      });
      return btn;
    },
  });
  map.addControl(new TrafficToggle());
}

// ---------- Autocompletamento indirizzi ----------
const places = { from: null, to: null };

function setupAutocomplete(key) {
  const input = $(key);
  const list = $(`${key}-suggest`);
  let timer, controller, items = [], active = -1;

  const render = () => {
    list.innerHTML = items
      .map((p, i) => `<li data-i="${i}" class="${i === active ? 'active' : ''}">${esc(p.main)}<small>${esc(p.sub)}</small></li>`)
      .join('');
  };
  const choose = (p) => {
    places[key] = p;
    input.value = p.label;
    items = [];
    render();
  };

  input.addEventListener('input', () => {
    places[key] = null;
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { items = []; render(); return; }
    timer = setTimeout(async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        items = await searchPlaces(q, controller.signal);
        active = -1;
        render();
      } catch {}
    }, 300);
  });

  input.addEventListener('keydown', (e) => {
    if (!items.length) return;
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; render(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; render(); e.preventDefault(); }
    if (e.key === 'Enter' && active >= 0) { choose(items[active]); e.preventDefault(); }
    if (e.key === 'Escape') { items = []; render(); }
  });

  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (li) choose(items[+li.dataset.i]);
  });
  input.addEventListener('blur', () => setTimeout(() => { items = []; render(); }, 150));
}
setupAutocomplete('from');
setupAutocomplete('to');

$('swap').addEventListener('click', () => {
  [places.from, places.to] = [places.to, places.from];
  [$('from').value, $('to').value] = [$('to').value, $('from').value];
});

// ---------- Veicolo, consumo e prezzo ----------
// Modello → alimentazioni disponibili → consumo automatico (modificabile).
// Prezzo automatico dal MIMIT (regione di partenza) oppure inserito a mano.
const vehicleSel = $('vehicle');
vehicleSel.innerHTML = VEHICLES.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('');

const modelOf = () => VEHICLES.find((v) => v.id === settings.vehicleId) ?? VEHICLES[0];

// Alimentazione valida per il modello scelto (se non disponibile, la prima del modello).
function ensureFuel() {
  const m = modelOf();
  if (!(settings.fuel in m.variants)) settings.fuel = Object.keys(m.variants)[0];
}
ensureFuel();

// Veicolo effettivo usato nei calcoli.
function currentVehicle() {
  const m = modelOf();
  const auto = settings.consumption == null;
  return { fuel: settings.fuel, consumption: auto ? m.variants[settings.fuel] : settings.consumption, autoConsumption: auto, model: m };
}

// Prezzi medi MIMIT (npm run update-prezzi): regionali in base alla partenza, altrimenti nazionali.
let mimit = null;
fetch(`${import.meta.env.BASE_URL}prezzi-carburanti.json`)
  .then((r) => (r.ok ? r.json() : null))
  .then((d) => {
    if (d) {
      mimit = d;
      mimit.byRegion = new Map(Object.entries(d.regions).map(([k, v]) => [regionKey(k), { name: k, prices: v }]));
    }
    renderVehicle();
    recompute();
  })
  .catch(() => renderVehicle());

function regionKey(name) {
  return String(name ?? '').split('/')[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}

// Prezzo usato nei calcoli e sua origine.
function priceFor(fuel) {
  const manual = settings.priceOverride?.[fuel];
  if (manual != null) return { price: manual, auto: false, from: 'inserito da te' };
  if (mimit && fuel !== 'elettrico') {
    const region = mimit.byRegion.get(regionKey(places.from?.region));
    const r = region?.prices[fuel];
    const date = new Date(mimit.date).toLocaleDateString('it-IT');
    if (r && r.n >= 5) return { price: r.price, auto: true, from: `media MIMIT ${region.name}, ${date}` };
    if (mimit.national[fuel]) return { price: mimit.national[fuel].price, auto: true, from: `media MIMIT Italia, ${date}` };
  }
  return { price: FUELS[fuel].price, auto: true, from: fuel === 'elettrico' ? 'prezzo medio indicativo alla colonnina' : 'valore indicativo' };
}

// Aggiorna i controlli della scheda costi (senza toccare il campo che l'utente sta scrivendo).
function renderVehicle() {
  const m = modelOf();
  const v = currentVehicle();
  const p = priceFor(v.fuel);
  const unit = FUELS[v.fuel].unit;

  vehicleSel.value = m.id;
  $('fuel-seg').innerHTML = Object.keys(FUELS)
    .map((f) => {
      const ok = f in m.variants;
      return `<button type="button" role="radio" aria-checked="${f === v.fuel}" data-fuel="${f}" ${ok ? '' : 'disabled title="Non disponibile per questo modello"'}>${FUELS[f].label}</button>`;
    })
    .join('');

  if (document.activeElement !== $('consumption')) $('consumption').value = v.consumption;
  $('cons-unit').textContent = `${unit}/100 km`;
  $('cons-tag').textContent = v.autoConsumption ? 'automatico' : 'tuo';
  $('cons-tag').className = `tag ${v.autoConsumption ? 'auto' : 'manual'}`;
  $('cons-reset').hidden = v.autoConsumption;

  if (document.activeElement !== $('price')) $('price').value = p.price;
  $('price-unit').textContent = `€/${unit}`;
  $('price-tag').textContent = p.auto ? 'automatico' : 'tuo';
  $('price-tag').className = `tag ${p.auto ? 'auto' : 'manual'}`;
  $('price-reset').hidden = p.auto;

  $('price-src').textContent =
    `Consumo: ${v.autoConsumption ? `medio indicativo ${m.name} ${FUELS[v.fuel].label.toLowerCase()}` : 'inserito da te'} · Prezzo: ${p.from}.`;
  if (document.activeElement !== $('toll-rate')) $('toll-rate').value = settings.tollRate;
}

function vehicleChanged({ reloadStations = false } = {}) {
  saveSettings();
  renderVehicle();
  recompute();
  if (reloadStations && lastRoute) loadStations(lastRoute);
}

vehicleSel.addEventListener('change', () => {
  settings.vehicleId = vehicleSel.value;
  settings.consumption = null; // nuovo modello: torno al consumo automatico
  ensureFuel();
  vehicleChanged({ reloadStations: true });
});
$('fuel-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-fuel]');
  if (!b || b.disabled || b.dataset.fuel === settings.fuel) return;
  settings.fuel = b.dataset.fuel;
  settings.consumption = null; // il consumo cambia con l'alimentazione
  vehicleChanged({ reloadStations: true });
});
$('consumption').addEventListener('input', (e) => {
  const val = parseFloat(e.target.value);
  if (!(val > 0)) return;
  settings.consumption = val;
  vehicleChanged();
});
$('cons-reset').addEventListener('click', () => { settings.consumption = null; vehicleChanged(); });
$('price').addEventListener('input', (e) => {
  const val = parseFloat(e.target.value);
  if (!(val > 0)) return;
  settings.priceOverride = { ...settings.priceOverride, [settings.fuel]: val };
  vehicleChanged();
});
$('price-reset').addEventListener('click', () => {
  const { [settings.fuel]: _, ...rest } = settings.priceOverride ?? {};
  settings.priceOverride = rest;
  vehicleChanged();
});
$('toll-rate').addEventListener('input', (e) => {
  const val = parseFloat(e.target.value);
  if (!(val >= 0)) return;
  settings.tollRate = val;
  saveSettings();
  recompute();
});
// Quando l'utente esce dal campo, mostro il valore effettivamente usato.
for (const id of ['consumption', 'price', 'toll-rate']) $(id).addEventListener('blur', renderVehicle);
renderVehicle();

// ---------- Calcolo percorso ----------
let lastRoute = null;

$('route-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError(null);
  const btn = $('submit');
  btn.disabled = true;
  btn.textContent = 'Calcolo in corso…';

  try {
    const from = places.from || (await firstMatch($('from').value, 'partenza'));
    const to = places.to || (await firstMatch($('to').value, 'arrivo'));
    places.from = from;
    places.to = to;

    const opts = { highways: $('opt-highways').checked, tolls: $('opt-tolls').checked };
    const route = await getRoute(from, to, opts);
    lastRoute = route;
    // Tempi di Valhalla come prima stima; TomTom li sostituisce appena risponde (stesso percorso).
    route.timing = { seconds: route.seconds, source: 'valhalla' };
    route.trafficPromise = getTraffic(route).catch((err) => ({ error: err.message }));
    drawRoute(route, from, to);
    $('results').hidden = false;
    renderVehicle(); // la regione di partenza (prezzi MIMIT) può essere cambiata
    recompute();
    showTraffic(route);
    loadVelox(route);
    loadIncidents(route);
    loadStations(route);
    loadRoadDevices(route);
    loadComuni(route);
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Calcola percorso';
  }
});

async function firstMatch(text, what) {
  const res = await searchPlaces(text.trim());
  if (!res.length) throw new Error(`Indirizzo di ${what} non trovato`);
  $(what === 'partenza' ? 'from' : 'to').value = res[0].label;
  return res[0];
}

function drawRoute(route, from, to) {
  routeLayer.clearLayers();
  censusLayer.clearLayers();
  stationLayer.clearLayers();
  incidentLayer.clearLayers();
  veloxLayer.clearLayers();
  L.polyline(route.shape, { color: '#000', weight: 9, opacity: 0.5 }).addTo(routeLayer);
  const line = L.polyline(route.shape, { color: '#4da3ff', weight: 5 }).addTo(routeLayer);
  L.circleMarker([from.lat, from.lon], { radius: 7, color: '#000', weight: 2, fillColor: '#fff', fillOpacity: 1 }).addTo(routeLayer);
  L.circleMarker([to.lat, to.lon], { radius: 7, color: '#000', weight: 2, fillColor: '#ffb020', fillOpacity: 1 }).addTo(routeLayer);
  map.fitBounds(line.getBounds(), { padding: [40, 40] });
}

function recompute() {
  if (!lastRoute) return;
  const v = currentVehicle();
  const c = computeCosts(lastRoute, v, priceFor(v.fuel).price, settings.tollRate);
  // Durata e velocità media: un solo valore, dalla fonte migliore disponibile per QUESTO percorso.
  const t = lastRoute.timing;
  const live = t.source === 'tomtom';
  $('r-km').textContent = `${num(lastRoute.km, 0)} km`;
  $('r-time').textContent = duration(t.seconds);
  $('r-speed').textContent = `${num(lastRoute.km / (t.seconds / 3600), 0)} km/h`;
  $('r-time-label').textContent = live ? 'Durata · traffico attuale' : 'Durata · stima';
  $('r-speed-label').textContent = live ? 'Velocità media · traffico attuale' : 'Velocità media · stima';
  $('r-toll').textContent = eur(c.toll);
  $('r-toll-km').textContent = lastRoute.tollKm ? `· ${num(lastRoute.tollKm, 0)} km` : '· nessuno';
  $('r-fuel').textContent = eur(c.fuel);
  // Mostro il calcolo: quantità × prezzo.
  $('r-fuel-amount').textContent = `· ${num(c.amount)} ${FUELS[v.fuel].unit} × ${priceFor(v.fuel).price.toLocaleString('it-IT', { minimumFractionDigits: 3 })} €`;
  $('r-total').textContent = eur(c.total);
}

// ---------- Traffico (TomTom) ----------
async function showTraffic(route) {
  const el = $('r-traffic');
  el.hidden = false;
  el.className = 'traffic-line muted';
  if (!tomtomEnabled()) {
    el.textContent = 'Tempi stimati senza traffico. Aggiungi la chiave TomTom per tempi reali con il traffico.';
    return;
  }
  el.textContent = 'Calcolo dei tempi con il traffico attuale…';
  const t = await route.trafficPromise;
  if (route !== lastRoute) return;
  if (!t || t.error) {
    el.textContent = `Traffico non disponibile${t?.error ? ` (${t.error})` : ''}: tempi stimati senza traffico.`;
    return;
  }
  // TomTom ha ricalcolato i tempi sullo stesso percorso: diventano i valori principali.
  route.timing = { seconds: t.seconds, source: 'tomtom' };
  recompute();

  const delayMin = Math.round(t.delay / 60);
  const level = delayMin >= 15 ? 'bad' : delayMin >= 5 ? 'warn' : 'ok';
  el.className = `traffic-line ${level}`;
  el.innerHTML = `<b>${delayMin > 0 ? `+${delayMin} min per traffico` : 'Traffico scorrevole'}</b>${
    t.noTraffic ? ` · a strada libera ${duration(t.noTraffic)}` : ''
  }${t.jams.length ? ` · ${t.jams.length} rallentamenti` : ''}<small>Tempi calcolati da TomTom su questo percorso, con il traffico di adesso.</small>`;
}

// ---------- Incidenti (TomTom) ----------
const MAGNITUDE = { minor: 'lieve', moderate: 'moderato', major: 'forte', undefined: 'indefinito', unknown: '' };

async function loadIncidents(route) {
  $('incidents-list').innerHTML = '';
  if (!tomtomEnabled()) {
    $('incidents-status').textContent = 'Aggiungi la chiave TomTom (VITE_TOMTOM_KEY) per vedere incidenti, code e cantieri.';
    return;
  }
  $('incidents-status').textContent = 'Ricerca di incidenti e rallentamenti…';
  let list;
  try {
    list = await incidentsAlongRoute(route.shape);
  } catch (err) {
    if (route === lastRoute) $('incidents-status').textContent = err.message;
    return;
  }
  if (route !== lastRoute) return;
  $('incidents-status').textContent = list.length
    ? `${list.length} segnalazioni nella tua direzione di marcia, in tempo reale.`
    : 'Nessuna segnalazione sul percorso in questo momento.';

  for (const inc of list) {
    const sev = inc.magnitude === 'major' || inc.category === 'roadClosed' ? 'bad' : inc.magnitude === 'moderate' ? 'warn' : 'ok';
    const color = { bad: '#e0322b', warn: '#ffb020', ok: '#4ade80' }[sev];
    const detail = [
      inc.roads.join(', '),
      inc.from && inc.to ? `${inc.from} → ${inc.to}` : inc.from,
      inc.delay ? `+${Math.round(inc.delay / 60)} min` : null,
      inc.length >= 100 ? `${num(inc.length / 1000)} km` : null,
      inc.endTime ? `fino al ${new Date(inc.endTime).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : null,
    ].filter(Boolean).join(' · ');
    const popup = `<strong>${inc.icon} ${esc(inc.label)}</strong><br>${esc(inc.description)}<br><small>${esc(detail)}</small>`;

    if (inc.points.length > 1) L.polyline(inc.points, { color, weight: 7, opacity: 0.9 }).bindPopup(popup).addTo(incidentLayer);
    const marker = L.marker(inc.points[0], {
      icon: L.divIcon({ className: 'incident-marker', html: `<div class="incident-icon ${sev}">${inc.icon}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
    }).bindPopup(popup).addTo(incidentLayer);

    const li = document.createElement('li');
    li.innerHTML = `<div class="incident-icon ${sev}">${inc.icon}</div>
      <div class="info">
        <strong>${esc(inc.label)}${MAGNITUDE[inc.magnitude] ? ` <small>· ${MAGNITUDE[inc.magnitude]}</small>` : ''}</strong>
        <small>km ${num(inc.km)} · ${esc(inc.description || '')}</small>
        ${detail ? `<small>${esc(detail)}</small>` : ''}
      </div>`;
    li.addEventListener('click', () => {
      map.flyTo(inc.points[0], 14, { duration: 0.8 });
      marker.openPopup();
      if (window.matchMedia('(max-width: 800px)').matches) window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('incidents-list').appendChild(li);
  }
}

// ---------- Distributori più economici (MIMIT) ----------
async function loadStations(route) {
  stationLayer.clearLayers();
  $('stations-list').innerHTML = '';
  const fuel = currentVehicle().fuel;
  if (fuel === 'elettrico') {
    $('stations-status').textContent = 'Per le auto elettriche i prezzi MIMIT non sono disponibili.';
    return;
  }
  $('stations-status').textContent = 'Ricerca dei distributori lungo il percorso…';
  const res = await cheapestAlongRoute(route, fuel);
  if (route !== lastRoute) return;
  if (!res) {
    $('stations-status').textContent = 'Dati distributori non presenti (esegui npm run update-prezzi).';
    return;
  }
  if (!res.stations.length) {
    $('stations-status').textContent = `Nessun distributore ${FUELS[fuel].label} trovato lungo il percorso.`;
    return;
  }
  const best = res.stations[0];
  const unit = FUELS[fuel].unit;
  const v = currentVehicle();
  const amount = (route.km * v.consumption) / 100;
  const saving = res.median ? (res.median - best.price) * amount : 0;
  $('stations-status').textContent =
    `${res.count} distributori ${FUELS[fuel].label} sul percorso · prezzi MIMIT del ${new Date(res.date).toLocaleDateString('it-IT')}.` +
    (saving >= 0.5 ? ` Rispetto al prezzo mediano sul percorso risparmi circa ${eur(saving)} per i ${num(amount)} ${unit} del viaggio.` : '');

  res.stations.forEach((s, i) => {
    const where = s.motorway ? `area di servizio${s.dir ? ` · dir. ${s.dir}` : ''}` : s.detour > 150 ? `a ${s.detour} m dal percorso` : 'sul percorso';
    const marker = L.marker([s.lat, s.lon], {
      icon: L.divIcon({ className: 'station-marker', html: `<div class="station-pin ${i === 0 ? 'best' : ''}">${s.price.toFixed(3)}</div>`, iconSize: [52, 22], iconAnchor: [26, 11] }),
    })
      .bindPopup(`<strong>⛽ ${esc(s.brand)}</strong> · ${esc(s.comune)} (${esc(s.prov)})<br>${esc(s.address)}<br>
        ${FUELS[fuel].label}: <b>${s.price.toFixed(3)} €/${unit}</b> ${s.self ? 'self' : 'servito'}<br><small>km ${num(s.km)} · ${esc(where)}</small>`)
      .addTo(stationLayer);

    const li = document.createElement('li');
    li.innerHTML = `<div class="station-price ${i === 0 ? 'best' : ''}">${s.price.toFixed(3)}<small>€/${unit}</small></div>
      <div class="info">
        <strong>${esc(s.brand)} · ${esc(s.comune)}</strong>
        <small>km ${num(s.km)} · ${esc(where)} · ${s.self ? 'self' : 'servito'}</small>
      </div>`;
    li.addEventListener('click', () => {
      map.flyTo([s.lat, s.lon], 16, { duration: 0.8 });
      marker.openPopup();
      if (window.matchMedia('(max-width: 800px)').matches) window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('stations-list').appendChild(li);
  });
}

// ---------- Autovelox (OSM + censimento) ----------
const LIMIT_SOURCE = {
  velox: 'indicato sul velox (OSM)',
  strada: 'limite della strada (OSM)',
  tomtom: 'limite della strada (TomTom)',
  stimato: 'stimato dal tipo di strada',
  ignoto: 'non disponibile',
};
const CENSUS_MATCH = {
  strada: { cls: 'ok', text: 'censito sulla strada' },
  comune: { cls: 'mid', text: 'comune con dispositivi censiti' },
  nessuno: { cls: '', text: 'nessun riscontro nel censimento' },
};

async function loadVelox(route) {
  $('r-velox-count').textContent = '…';
  $('velox-status').textContent = 'Ricerca autovelox lungo il percorso…';
  $('velox-list').innerHTML = '';
  try {
    const { cameras, updated, covered, oppositeCount } = await getSpeedCameras(route.shape);
    // Dove il limite è solo stimato dal tipo di strada, uso quello di TomTom se disponibile.
    const traffic = await route.trafficPromise;
    if (traffic && !traffic.error) {
      for (const c of cameras) {
        if (c.limitSource !== 'stimato' && c.limitSource !== 'ignoto') continue;
        const kmh = speedLimitAt(traffic, [c.lat, c.lon]);
        if (kmh) { c.limit = kmh; c.limitSource = 'tomtom'; }
      }
    }
    if (route !== lastRoute) return; // nel frattempo è stato calcolato un altro percorso
    const partial = covered < 0.99;
    $('r-velox-count').textContent = partial && !cameras.length ? '—' : cameras.length;
    const when = (updated ? `Dati aggiornati al ${new Date(updated).toLocaleDateString('it-IT')}.` : '') +
      (oppositeCount ? ` Esclusi ${oppositeCount} velox sulla carreggiata opposta.` : '');
    $('velox-status').innerHTML = partial
      ? `<span class="warn-text">⚠ Dati autovelox disponibili solo per il ${Math.round(covered * 100)}% del percorso: le altre zone non sono ancora state scaricate.</span> ${when}`
      : cameras.length ? when : `Nessun autovelox segnalato su questo percorso. ${when}`;
    cameras.forEach(addVelox);
  } catch (err) {
    $('r-velox-count').textContent = '—';
    $('velox-status').textContent = err.message;
  }
}

function signHtml(limit, estimated) {
  return `<div class="sign ${limit ? '' : 'unknown'} ${estimated ? 'est' : ''}">${limit ?? '?'}</div>`;
}

function veloxTitle(c) {
  const road = c.road ? roadLabel(c.road) : null;
  return c.name || [road, c.roadName].filter(Boolean).join(' · ') || c.comuneName || 'Autovelox';
}

// Tipologia: dal dispositivo censito sulla stessa strada, altrimenti "fisso"
// (in OpenStreetMap sono mappate solo le postazioni fisse).
const VELOX_TYPES = {
  tutor: { short: 'Tutor', long: 'Tutor · velocità media' },
  mobile: { short: 'Mobile', long: 'Postazione mobile' },
  fixed: { short: 'Fisso', long: 'Autovelox fisso' },
};
function veloxType(c) {
  const tipo = c.census === 'strada' ? c.censusDevices?.[0]?.tipo : null;
  if (tipo === 'velocità media') return { key: 'tutor', ...VELOX_TYPES.tutor };
  if (tipo === 'mobile') return { key: 'mobile', ...VELOX_TYPES.mobile };
  return { key: 'fixed', ...VELOX_TYPES.fixed };
}

// Street View di Google (link pubblico, nessuna chiave), orientato nella direzione di marcia.
function streetViewUrl(c) {
  const p = new URLSearchParams({ api: '1', map_action: 'pano', viewpoint: `${c.lat},${c.lon}`, heading: String(c.heading ?? 0), pitch: '0', fov: '80' });
  return `https://www.google.com/maps/@?${p}`;
}

function addVelox(c) {
  const est = c.limitSource === 'stimato';
  const match = CENSUS_MATCH[c.census] ?? CENSUS_MATCH.nessuno;
  const type = veloxType(c);
  const title = veloxTitle(c);
  const limitText = c.limit ? `${est ? '~' : ''}${c.limit} km/h` : 'non indicato';
  const sv = streetViewUrl(c);

  // Sulla mappa: cartello con il limite + etichetta con la tipologia, sempre visibili.
  const marker = L.marker([c.lat, c.lon], {
    zIndexOffset: 1000,
    title: `${type.long} · ${limitText}`,
    icon: L.divIcon({
      className: 'velox-marker',
      html: `<div class="vx vx-${type.key}">${signHtml(c.limit, est)}<span class="vx-tag">${type.short}</span></div>`,
      iconSize: [48, 54],
      iconAnchor: [24, 18],
      popupAnchor: [0, -18],
    }),
  })
    .bindPopup(
      `<div class="vx-pop">
        <div class="vx-pop-head">
          ${signHtml(c.limit, est)}
          <div><b>${type.long}</b><small>${esc(title)}</small></div>
        </div>
        <dl>
          <dt>Limite</dt><dd><b>${limitText}</b> <small>${LIMIT_SOURCE[c.limitSource]}</small></dd>
          <dt>Dove</dt><dd>km ${num(c.km)} del percorso${c.comuneName ? ` · ${esc(c.comuneName)}` : ''}</dd>
          ${c.road || c.roadName ? `<dt>Strada</dt><dd>${esc([c.road ? roadLabel(c.road) : null, c.roadName].filter(Boolean).join(' · '))}</dd>` : ''}
          <dt>Censimento</dt><dd><span class="badge ${match.cls}">${match.text}</span></dd>
        </dl>
        ${c.censusDevices?.length && c.census === 'strada' ? `<ul class="popup-list">${c.censusDevices.slice(0, 3).map(deviceLine).join('')}</ul>` : ''}
        <a class="btn-sv" href="${sv}" target="_blank" rel="noopener">👁 Guarda in Street View</a>
      </div>`,
      { maxWidth: 300, minWidth: 240 }
    )
    .addTo(veloxLayer);

  const li = document.createElement('li');
  li.innerHTML = `${signHtml(c.limit, est)}
    <div class="info">
      <strong><span class="vx-chip vx-${type.key}">${type.short}</span> ${esc(title)}</strong>
      <small>km ${num(c.km)} · ${limitText}${est ? ' (stimato)' : ''}</small>
      <span class="badge ${match.cls}">${match.text}</span>
    </div>
    <a class="sv-link" href="${sv}" target="_blank" rel="noopener" title="Guarda in Street View">👁</a>`;
  li.querySelector('.sv-link').addEventListener('click', (e) => e.stopPropagation());
  li.addEventListener('click', () => {
    map.flyTo([c.lat, c.lon], 17, { duration: 0.8 });
    marker.openPopup();
    if (window.matchMedia('(max-width: 800px)').matches) window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('velox-list').appendChild(li);
}

function deviceLine(d) {
  return `<li>${esc([d.marca, d.modello].filter(Boolean).join(' '))} <small>· ${esc(d.tipo)} · ${esc(d.ente)}</small></li>`;
}

// ---------- Dispositivi censiti sulle strade del percorso ----------
async function loadRoadDevices(route) {
  $('roads-status').textContent = 'Verifica delle strade percorse…';
  $('roads-list').innerHTML = '';
  const segs = await roadDevicesAlongRoute(route);
  if (route !== lastRoute) return;
  if (!segs) {
    $('roads-status').textContent = 'Dati del censimento non disponibili (esegui npm run build-data).';
    return;
  }
  const total = segs.reduce((a, s) => a + s.devices.length, 0);
  $('roads-status').textContent = total
    ? `${total} postazioni censite sulle strade che percorri, nella stessa provincia. Il km indicato è quello della strada (non del viaggio): verifica se il tuo tratto lo comprende.`
    : 'Nessun dispositivo censito con indicazione di strada sulle strade del percorso.';

  for (const seg of segs) {
    const box = document.createElement('details');
    box.className = 'road-group';
    box.open = segs.length <= 3;
    box.innerHTML = `
      <summary>
        <span class="road-shield ${seg.ref.startsWith('A') ? 'motorway' : ''}">${esc(roadLabel(seg.ref))}</span>
        <span>km ${num(seg.fromKm, 0)}–${num(seg.toKm, 0)} del viaggio${seg.provs.length ? ` · ${esc(seg.provs.join(', '))}` : ''}</span>
        <b>${seg.devices.length}</b>
      </summary>
      <ul>${seg.devices.map(roadDeviceLine).join('')}</ul>`;
    $('roads-list').appendChild(box);
  }
}

function roadDeviceLine(d) {
  const r = d.road;
  const km = r.km != null ? (r.kmTo != null ? `km ${num(r.km)} → ${num(r.kmTo)}` : `km ${num(r.km)}`) : 'km n.d.';
  return `<li>
    <div><span class="badge type">${esc(d.tipo)}${d.count > 1 ? ` ×${d.count}` : ''}</span> ${esc(km)} della strada${r.dir ? ` · dir. ${esc(r.dir.toLowerCase())}` : ''}</div>
    <small>${esc(d.ente)} · ${esc([d.marca, d.modello].filter(Boolean).join(' '))} · ${d.verified ? 'stessa strada e provincia' : '<em>provincia non verificata</em>'}</small>
  </li>`;
}

// ---------- Comuni con dispositivi censiti ----------
async function loadComuni(route) {
  $('census-status').textContent = 'Verifica dei comuni attraversati…';
  $('census-list').innerHTML = '';
  const comuni = await comuniAlongRoute(route.shape);
  if (route !== lastRoute) return;

  if (!comuni) {
    $('census-status').textContent = 'Dati del censimento non disponibili (esegui npm run build-data).';
    return;
  }
  $('census-status').textContent = comuni.length
    ? `${comuni.length} comuni attraversati hanno dispositivi nel censimento MIT (anche mobili, senza posizione fissa).`
    : 'Nessun comune attraversato ha dispositivi nel censimento MIT.';

  for (const c of comuni) {
    const layer = L.polygon(c.polys, {
      color: '#e0322b', weight: 1, opacity: 0.5, fillColor: '#e0322b', fillOpacity: 0.06,
    })
      .bindPopup(`<strong>${esc(c.name)} (${esc(c.prov)})</strong><br>${esc(c.enti.join(', '))}<ul class="popup-list">${c.devices.map(deviceLine).join('')}</ul>`)
      .addTo(censusLayer);

    const types = countBy(c.devices.map((d) => d.tipo));
    const li = document.createElement('li');
    li.innerHTML = `
      <div class="census-head">
        <strong>${esc(c.name)} <small>(${esc(c.prov)})</small></strong>
        <span class="muted">km ${num(c.km, 0)}</span>
      </div>
      <div class="chips">${Object.entries(types).map(([t, n]) => `<span class="badge type">${n} ${esc(t)}</span>`).join('')}</div>`;
    li.addEventListener('click', () => {
      map.flyToBounds(layer.getBounds(), { duration: 0.8, padding: [30, 30] });
      layer.openPopup();
    });
    $('census-list').appendChild(li);
  }
}

// ---------- Utilità ----------
function countBy(arr) {
  return arr.reduce((acc, k) => ((acc[k] = (acc[k] || 0) + 1), acc), {});
}
function showError(msg) {
  $('error').hidden = !msg;
  $('error').textContent = msg || '';
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}
