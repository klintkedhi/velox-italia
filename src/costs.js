// Calcolo costi del viaggio.
export function computeCosts(route, vehicle, fuelPrice, tollRate) {
  const amount = (route.km * vehicle.consumption) / 100; // litri o kWh
  const fuel = amount * fuelPrice;
  const toll = route.tollKm * tollRate;
  return {
    amount,
    fuel,
    toll,
    total: fuel + toll,
    avgSpeed: route.km / (route.seconds / 3600),
  };
}

export const eur = (v) => v.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
export const num = (v, d = 1) => v.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });

export function duration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}
