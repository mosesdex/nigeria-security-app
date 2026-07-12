# Data pipeline

Turns open sources into the compact JSON every product in this repo consumes. No API keys, no logins, no scraping of protected systems.

## Scripts

### `ingest.py` — ACLED → processed JSON
Reads the three ACLED "Nigeria: Conflict Events" workbooks published openly on the [Humanitarian Data Exchange](https://data.humdata.org/dataset/nigeria-acled-conflict-data) (political violence, civilian targeting, demonstrations — each ~274k rows of state × LGA × month) and aggregates them into:

- `data/states.json` — per state: zone, pcode, and `{events, fatalities, by_category}` across three windows (last 12 / 24 / 60 months)
- `data/lga.json` — ~679 LGAs with recent activity, last-12/24-month events & fatalities
- `data/national_timeseries.json` — monthly national totals since 2015, split by category
- `data/latest.json` — headline snapshot: national windows, top-10 states, six-zone rollup, `data_through`

Requires the three source workbooks. Download them from the HDX dataset page (resource names begin `nigeria_HRP_...by_month-year...xlsx`) into a directory, then point the script at it:

```bash
python3 -m venv .venv && ./.venv/bin/pip install openpyxl
RAW_DIR=/path/to/downloaded/xlsx ./.venv/bin/python ingest.py
```

Default `RAW_DIR` is a sibling `rawdata/` folder. The script is a pure aggregation — every output number is a count of *reported* events (a lower bound) and carries no interpretation.

### `fetch_gdelt.py` — live news → `news.json`
Queries the fully-open **GDELT DOC 2.0** API (no key) for recent Nigerian security headlines, dedupes, drops obvious sports/entertainment noise, geo-tags by state mentioned in the headline (word-boundary matching so "Niger" ≠ "Nigeria"), and writes `data/news.json`.

```bash
python3 fetch_gdelt.py
```

GDELT rate-limits aggressively (HTTP 429); the script backs off and retries, and the products degrade gracefully when the feed is thin. This is a **signal** layer — every headline is shown downstream as *unverified*, never as confirmed fact.

### `connectors.py` — the ingestion framework
Every catalogued source is a connector in one of three modes:
- **live** — fully open, no key: fetched on every run (ACLED-via-HDX, GDELT, World Bank, HDX CKAN, UNHCR ODP, geoBoundaries).
- **adapter** — free but credential-gated: a ready adapter reads a key/token from an env var and reports `needs_credential` without it (ACLED API, UCDP `UCDP_TOKEN`, IOM DTM `DTM_SUBSCRIPTION_KEY`, NASA FIRMS `FIRMS_MAP_KEY`, ReliefWeb `RELIEFWEB_APPNAME`).
- **manual** — PDF/dashboard only: catalogued, reviewed by hand, not auto-ingested.

```bash
python3 connectors.py       # run connectors, print status
```

### `health_check.py` — live source health probe
Probes every URL in `sources-catalog.json` and writes `data/source-health.json` with each source's HTTP status, response time, and an honest classification (live / auth_gated / ssl_expired / degraded / down). This is the transparency backbone — it caught, for example, the expired TLS cert on the Ministry of Police Affairs site.

### `ingest_all.py` — orchestrator + provenance ledger
Runs the connectors and the health probe, then writes **`data/ingestion-status.json`** — the single machine-readable record of what ran, what each connector returned, and when. The site's [Transparency page](../transparency/) renders it directly.

```bash
python3 ingest_all.py       # connectors + health + provenance ledger
```

## One-shot refresh
From the repo root: `./refresh.sh` (re-fetches news, re-aggregates, and regenerates the ingestion/health ledgers; ACLED workbooks must be re-downloaded manually as they're large and updated weekly on HDX).

## Provenance
- ACLED via HDX — CC BY-NC 4.0
- GDELT — open
- geoBoundaries (map) — CC-BY
Nothing here bypasses authentication, paywalls, or access controls.
