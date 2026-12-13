// Modelli con i consumi medi indicativi (ciclo misto WLTP) per ogni alimentazione disponibile.
// Unità: L/100 km (benzina, diesel, GPL), kg/100 km (metano), kWh/100 km (elettrico).
// Sono valori di partenza: nell'app l'utente può sempre modificarli.
export const VEHICLES = [
  { id: 'generica', name: 'Auto generica', variants: { benzina: 6.5, diesel: 5.3, gpl: 8.5, metano: 4.3, elettrico: 17 } },
  { id: 'panda', name: 'Fiat Panda', variants: { benzina: 5.3, gpl: 6.9, metano: 3.1 } },
  { id: '500', name: 'Fiat 500', variants: { benzina: 5.3, elettrico: 14.5 } },
  { id: 'ypsilon', name: 'Lancia Ypsilon', variants: { benzina: 5.2, elettrico: 14.6 } },
  { id: 'yaris', name: 'Toyota Yaris Hybrid', variants: { benzina: 3.8 } },
  { id: 'clio', name: 'Renault Clio', variants: { benzina: 5.4, gpl: 6.6 } },
  { id: '208', name: 'Peugeot 208', variants: { benzina: 5.4, diesel: 4.2, elettrico: 15.5 } },
  { id: 'avenger', name: 'Jeep Avenger', variants: { benzina: 5.6, elettrico: 15.9 } },
  { id: 'sandero', name: 'Dacia Sandero', variants: { benzina: 5.4, gpl: 7.0 } },
  { id: 'duster', name: 'Dacia Duster', variants: { benzina: 6.0, diesel: 4.8, gpl: 7.3 } },
  { id: 'golf', name: 'Volkswagen Golf', variants: { benzina: 5.8, diesel: 4.5 } },
  { id: 'troc', name: 'Volkswagen T-Roc', variants: { benzina: 6.3, diesel: 5.0 } },
  { id: 'bmw3', name: 'BMW Serie 3', variants: { benzina: 6.4, diesel: 4.9 } },
  { id: 'model3', name: 'Tesla Model 3', variants: { elettrico: 14.0 } },
];

export const FUELS = {
  // Prezzi di riserva: l'app usa i prezzi MIMIT aggiornati (public/prezzi-carburanti.json) se disponibili.
  benzina: { label: 'Benzina', unit: 'L', price: 1.92 },
  diesel: { label: 'Diesel', unit: 'L', price: 2.19 },
  gpl: { label: 'GPL', unit: 'L', price: 0.85 },
  metano: { label: 'Metano', unit: 'kg', price: 2.18 },
  elettrico: { label: 'Elettrico', unit: 'kWh', price: 0.45 },
};

// Tariffa media autostradale italiana, classe A (auto), IVA inclusa.
export const TOLL_EUR_PER_KM = 0.085;
