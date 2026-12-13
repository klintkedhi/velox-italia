# Velox Italia

Web app: inserisci partenza e arrivo, scegli se usare autostrade e pedaggi, e vedi:
- gli autovelox sul percorso, con il limite di velocità
- distanza, durata e velocità media
- costo stimato di pedaggi e carburante, in base al modello dell'auto

## Avvio

```bash
npm install
npm run dev            # apre http://localhost:5173
```

## Aggiornare i dati

```bash
npm run update-velox   # scarica autovelox + strade vicine da OpenStreetMap (a riquadri, riprende se interrotto)
npm run build-data     # unisce OSM + censimento MIT (src/data/censimentovelox.csv) + confini comuni/province
```

`build-data` produce in `public/`:

| File | Contenuto |
|---|---|
| `velox-italia.json` | autovelox OSM con limite (dal velox, dalla strada o stimato dal tipo di strada), comune e riscontro nel censimento |
| `dispositivi-strade.json` | dispositivi del censimento con strada e km nelle note (Tutor, Province, ANAS…) |
| `comuni-censiti.json` | comuni con dispositivi censiti, con i confini |
| `province.json` | confini provinciali, per filtrare i dispositivi per provincia |

Come vengono dedotti i dati mancanti:
- **Limite**: `maxspeed` del velox → `maxspeed` della strada OSM più vicina → limite generale del Codice della Strada per quel tipo di strada (mostrato come *stimato*).
- **Ente del censimento**: codice catastale (anche in campi sporchi) → nome del comune nel nome dell'ente → Provincia / Polizia Stradale.
- **Provincia dei Tutor**: dalle località citate nelle note dopo "TRATTA".

## Servizi usati (gratuiti, senza chiavi API)

| Funzione | Servizio |
|---|---|
| Ricerca indirizzi | Photon (komoot) |
| Percorso | Valhalla (valhalla1.openstreetmap.de) |
| Autovelox | OpenStreetMap, via Overpass API |
| Mappa | Leaflet + CARTO dark |

## Pubblicazione

Ogni push su `main` compila il sito e lo pubblica su GitHub Pages (`.github/workflows/deploy.yml`):
https://klintkedhi.github.io/velox-italia/

## Struttura

```
src/
  main.js          interfaccia e mappa
  api/geocode.js   ricerca indirizzi
  api/route.js     percorso (Valhalla)
  api/velox.js     autovelox lungo il percorso
  geo.js           calcoli geometrici
  costs.js         costi e formattazione
  data/vehicles.js modelli auto, consumi, prezzi
scripts/update-velox.mjs
public/velox-italia.json
```

## Limiti

- I pedaggi sono stimati con una tariffa media al km (classe A ≈ 0,085 €/km), modificabile nell'app.
- I dati sugli autovelox dipendono da OpenStreetMap e possono essere incompleti.
- I server pubblici gratuiti hanno limiti d'uso: per la produzione conviene ospitarne di propri.
