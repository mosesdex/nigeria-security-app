# Nigeria Security Alerts — Mobile PWA (Phase 2)

An offline-first, installable Progressive Web App that surfaces reported conflict
figures for every Nigerian state and LGA, plus an **unverified** news-signal layer.
Built mobile-first / Android-first, designed to work on 2G/3G and fully offline
after the first load. No framework, no CDNs, no external requests — everything is
inlined so it works with no connection.

> **This is an information tool, not an emergency service.** It cannot dispatch
> help and it does not know or track the user's location. All the safety copy in
> the app reinforces this.

## Files

| File | Purpose |
|------|---------|
| `index.html` | The entire app: UI, styles, and vanilla-JS logic in one file. |
| `manifest.webmanifest` | PWA manifest — makes the app installable (standalone). |
| `sw.js` | Service worker — caches the app shell + `../data/*.json` and serves offline. |
| `icon.svg` | App / launcher icon (SVG, scales to any size, maskable). |
| `README.md` | This file. |

The app reads the already-processed data at the repo's `/data/` directory
(`states.json`, `lga.json`, `latest.json`, `national_timeseries.json`,
`news.json`). It never modifies that data.

## Run / test locally

Service workers require an HTTP origin (not `file://`), and the app reads data
from `../data/`, so serve from the **repo root**:

```bash
cd "/Users/dex/NG Problem & Solve/nigeria-security-platform"
python3 -m http.server 8080
```

Then open: **http://localhost:8080/mobile-pwa/**

Quick checks:

```bash
curl -I http://localhost:8080/mobile-pwa/          # 200
curl -I http://localhost:8080/data/states.json     # 200
```

### Test offline behaviour
1. Load http://localhost:8080/mobile-pwa/ once with the server running (this
   registers the service worker and caches the shell + data).
2. In DevTools → Application → Service Workers, tick **Offline** (or stop the
   Python server), then reload. The app opens and shows the saved data. An
   "Offline — showing saved data" ribbon appears under the header.
3. Reconnect — figures refresh automatically in the background.

### Install as an app
Open in Chrome on Android (or desktop Chrome) → menu → **Install app / Add to
Home screen**. It launches standalone using `icon.svg`.

## How the offline cache works

Two caches, versioned by a `VERSION` constant (`v1`) in both `sw.js` and
`index.html`. Bump it to invalidate old caches on deploy.

- **`nsa-shell-v1`** — the app shell (`index.html`, manifest, icon). On
  `install` these are precached. The `fetch` handler serves them
  **cache-first with background revalidation** (stale-while-revalidate), and
  navigations fall back to the cached `index.html`, so the app opens with no
  network.
- **`nsa-data-v1`** — the five `../data/*.json` files. The processed data lives
  **outside the service-worker scope** (`/data/` vs the SW's `/mobile-pwa/`
  scope), so the SW cannot intercept those `fetch`es. To stay robust the app
  uses a two-part strategy:
  1. `sw.js` **precaches** the data files on install (best-effort) so the very
     first offline session already has them, and
  2. `index.html`'s `loadJSON()` reads data **directly from the Cache API**
     (cache-first) and revalidates from the network in the background, writing
     fresh copies back into `nsa-data-v1`. If the network is down and nothing is
     cached, it fails gracefully with a friendly "connect once" message.

This means the app works fully offline after the first successful load,
regardless of the SW scope limitation.

## Screens

- **My Area** — pick your state + LGA (persisted in `localStorage`, never sent
  anywhere). Shows a Low/Elevated/High/Severe **risk banner** derived from the
  state's last-12-month reported fatalities, the zone, 12-month fatalities/events,
  a "what's driving it" fatalities-by-type breakdown (political violence /
  civilian targeting / demonstrations), your LGA's own figures, and the
  hardest-hit LGAs in the state.
- **Alerts** — the `news.json` feed, every item stamped **UNVERIFIED SIGNAL**.
  Toggle between "My state" and "All Nigeria". Degrades to a friendly empty
  state (the feed is intentionally sparse, currently ~6 articles).
- **Ranking** — a light, map-free ranked list of states and LGAs by reported
  fatalities, with a search box. Zone-coloured dots for quick orientation.
- **Safety** — public emergency numbers (**112** national, **199** police) with a
  note to verify locally, practical safety guidance, a "how to read the data"
  explainer (all counts are reported **lower bounds**), and the privacy /
  not-an-emergency-service statement.

Navigation is a thumb-friendly bottom tab bar with large tap targets; the layout
is tuned for 375px-wide screens and supports light/dark (system + manual toggle).

Risk thresholds (state last-12-month fatalities): `<50` Lower · `50–299`
Elevated · `300–999` High · `≥1000` Severe.

Data source line shown throughout: **ACLED via HDX (open) · GDELT**, with
`data_through` from `latest.json`.

## Production-ready vs. what a real deployment would add

**Production-ready now**
- Fully self-contained, offline-first, installable PWA with versioned caching.
- Safe-by-default framing: unverified signals clearly labelled, reported figures
  labelled as lower bounds, explicit "not an emergency service / does not track
  you" copy.
- Accessible, responsive, low-bandwidth (single small HTML file, no external
  fetches beyond the JSON data).

**A real deployment would add**
- **Served over HTTPS** with a proper host, and `Service-Worker-Allowed: /`
  headers (or the SW placed at the site root) so the worker can intercept
  `/data/` requests directly instead of relying on the in-page Cache API.
- **Raster PWA icons** (192/512 PNG + maskable) generated from `icon.svg` for
  the widest launcher support.
- **Real push notifications** via a push service (Web Push + VAPID, or FCM) so
  high-severity changes reach users without opening the app — the current build
  is pull/refresh only.
- **Verified alerting**: a human-/model-in-the-loop pipeline that promotes
  unverified GDELT signals to confirmed alerts before they are shown as fact.
- **Localisation** (Hausa, Yoruba, Igbo, Nigerian Pidgin) and further data-saver
  tuning (delta updates, gzip/brotli, background sync).
- Analytics/telemetry with privacy safeguards, and CI to regenerate/validate the
  data contract.
