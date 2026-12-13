// Ricerca indirizzi con Photon (OpenStreetMap), limitata all'area italiana.
const PHOTON = 'https://photon.komoot.io/api/';
const ITALY_BBOX = '6.6,35.4,18.6,47.1';

export async function searchPlaces(query, signal) {
  const url = `${PHOTON}?q=${encodeURIComponent(query)}&limit=6&bbox=${ITALY_BBOX}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error('Ricerca indirizzi non disponibile');
  const data = await res.json();
  return data.features.map((f) => {
    const p = f.properties;
    const main = p.name || [p.street, p.housenumber].filter(Boolean).join(' ') || p.city;
    const sub = [p.city !== main ? p.city : null, p.county, p.state]
      .filter(Boolean)
      .filter((v, i, a) => a.indexOf(v) === i)
      .join(', ');
    const [lon, lat] = f.geometry.coordinates;
    return { main, sub, label: sub ? `${main}, ${sub}` : main, lat, lon, region: p.state ?? null };
  });
}
