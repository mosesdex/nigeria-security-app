# Phase 4 — Community Incident-Reporting API (safety-by-design)

Part of the **Nigeria Security Platform**. This service lets ordinary people report
security incidents (armed attacks, kidnappings, banditry, ambushes, etc.) and lets a
small moderation team promote reports from *rumour* to *published fact*.

It is deliberately the **last and hardest** phase. Collecting reports is easy;
Ushahidi proved that in Kenya in 2008. The hard, unsolved part is **verification and
harm-avoidance** — which is exactly where crowd-reporting platforms have historically
failed. So the defining feature of this API is not the feed. It is the **safety
model**.

---

## The safety model (read this first)

Every rule below is enforced in code, not left to good intentions.

1. **No perpetrator ethnicity, tribe, or religion. Ever.**
   The shared schema (`../shared/schema.js`) has *no* such field, and `validateReport`
   actively **rejects** any request that smuggles one in (`ethnicity`, `tribe`,
   `religion`). This is not an accident of design — Nigerian security forces and
   militias have used ethnic labelling (notably against Fulani communities) as a
   targeting input. A citizen report must never become fuel for a reprisal. A request
   containing such a field returns **HTTP 400** with an explicit policy error. That
   rejection is a **feature**, and it is one of the test suite's key assertions.

2. **No individual names.** `name`, `suspect_name`, `victim_name` are likewise
   rejected by policy. Actor is a fixed enum of neutral categories
   (`unknown_gunmen`, `armed_group`, `state_security_forces`, …) — never free-text
   identity. Free-text `description` is length-capped and only shown publicly after a
   human moderates it.

3. **Unverified by default.** A new report enters as `unverified` and is **hidden**
   from the default public feed. Nothing a stranger types is published automatically.
   `GET /reports` returns only `verified` / `corroborated` reports unless you
   explicitly ask for `?status=unverified`, and those are returned loudly tagged with a
   warning so a deep link can never masquerade as confirmed fact.

4. **Data minimisation.** Reporter contact is optional. If supplied, it is **hashed**
   (never stored raw) and kept in a **separate structure** (`store.contacts.json`) that
   **no public endpoint can read**. Public records carry a whitelist of safe fields
   only — zero PII. The public serialiser is allow-list based, so a new internal field
   can't leak by accident.

5. **Human-in-the-loop moderation.** Auto-corroboration (see below) only **raises a
   hint** for a moderator. It never publishes anything. Every status change is written
   to an append-only **audit trail** (`audit.json`) with a moderator fingerprint,
   timestamp, and before/after status.

6. **Anti-flooding.** Per-IP token-bucket rate limiting resists spam and coordinated
   flooding (`429` once the bucket empties).

7. **The Ushahidi lesson.** *A map that exists is not the same as responders who act.*
   This API is a moderated evidence pipeline, not a promise of response. It is honest
   about what it is (see Limitations).

---

## Endpoints

Base URL in examples: `http://127.0.0.1:8981`.

### `POST /reports` — submit a community report
Runs the body through the shared-schema validator, assigns an id + timestamp, sets
`verification_status:"unverified"`, stores it, and returns the **sanitised public
view** (no PII, no hint, no channel). Rate-limited per IP.

```bash
curl -s -X POST http://127.0.0.1:8981/reports \
  -H 'Content-Type: application/json' \
  -d '{
        "state":"Kaduna",
        "incident_type":"armed_attack",
        "actor_category":"unknown_gunmen",
        "severity":"danger",
        "description":"Gunfire near the central market",
        "channel":"app",
        "reporter_contact":"+2348012345678"
      }'
```
Response (note: `reporter_contact` is **not** echoed):
```json
{
  "id": "8311071d-a455-434b-bf93-fa07b6ade767",
  "state": "Kaduna", "zone": "North West", "lga": null,
  "incident_type": "armed_attack", "actor_category": "unknown_gunmen",
  "severity": "danger", "description": "Gunfire near the central market",
  "occurred_at": "2026-07-12T11:25:22.111Z",
  "created_at": "2026-07-12T11:25:22.111Z",
  "verification_status": "unverified"
}
```

Rejected example (forbidden field → **400**, this is intentional):
```bash
curl -s -X POST http://127.0.0.1:8981/reports -H 'Content-Type: application/json' \
  -d '{"state":"Kaduna","incident_type":"armed_attack","ethnicity":"Fulani"}'
# {"ok":false,"errors":["field 'ethnicity' is not permitted by policy and was rejected"]}
```

Valid fields (all optional except `state` + `incident_type`):
`state`, `incident_type`, `actor_category`, `severity`, `description`, `lga`,
`occurred_at`, `channel`, `reporter_contact` (hashed & minimised, never public).
Enums live in `../shared/schema.js`.

### `GET /reports` — public feed
Default returns **only** `corroborated` / `verified` reports.
- `?status=unverified` — transparency mode; returns unverified reports, each tagged
  `"unverified":true` with a `warning`.
- `?state=Kaduna` — filter by state.
- `?limit=50` — cap results (default 100, max 500).

```bash
curl -s http://127.0.0.1:8981/reports
curl -s "http://127.0.0.1:8981/reports?status=unverified&state=Kaduna&limit=20"
```

### `GET /reports/:id` — single report (public view)
Verified/corroborated reports return the clean public view. Unverified/disputed reports
are returned but tagged with a warning so they can't pose as confirmed.

### `GET /stats`
Counts by status, by state, and by incident type.
```bash
curl -s http://127.0.0.1:8981/stats
```

### `GET /health`
```bash
curl -s http://127.0.0.1:8981/health
# {"status":"ok","reports":12,"pending":3}
```

### Moderation (protected by `X-Moderator-Token`)

**`GET /moderation/queue`** — unverified + disputed reports awaiting review, oldest
first, with the moderator-only `corroboration_hint`, `channel`, and a `has_contact`
boolean (still no raw PII).
```bash
curl -s http://127.0.0.1:8981/moderation/queue \
  -H 'X-Moderator-Token: dev-moderator-token'
```

**`POST /moderation/:id`** — body `{ "decision": "...", "note": "..." }` where
`decision` ∈ `verify | corroborate | dispute | reject`. Updates status and appends to
`audit.json`.
```bash
curl -s -X POST http://127.0.0.1:8981/moderation/<ID> \
  -H 'X-Moderator-Token: dev-moderator-token' \
  -H 'Content-Type: application/json' \
  -d '{"decision":"verify","note":"confirmed against partner wire report"}'
```

Moderation workflow:
```
citizen POST → unverified ──(moderator)──► verified     → shown in public feed
                    │                       corroborated → shown in public feed
                    │                       disputed     → back in queue, hidden
                    └───────────────────►   rejected     → hidden, spam/unsafe
```

---

## How corroboration works

When a report arrives the service computes a **`corroboration_hint`** (moderator-only —
never public, never auto-publishing). The hint fires when **either**:

- **Multiple independent reports:** ≥ 2 independent `unverified` reports for the same
  `state` + `incident_type` within the last **60 minutes**. Independence is
  approximated by distinct reporter source hashes where available; otherwise each
  submission counts once. (This is a weak signal by design — see Limitations.)
- **Known hotspot:** the report's `state` is a known high-fatality hotspot in the
  processed reference data (`../data/states.json`), defined as
  `last12.fatalities >= 500`. That threshold selects the ~10 states that dominate the
  violence data (Borno, Zamfara, Katsina, Sokoto, Niger, Plateau, Benue, Kaduna,
  Kebbi, Kwara) and excludes the long low-intensity tail.

The hint is a **prompt for a human**, not a verdict. A moderator still has to click
`verify`/`corroborate` for anything to reach the public feed.

---

## Environment variables

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `8980` | HTTP port. |
| `MODERATOR_TOKEN` | `dev-moderator-token` | Token for `X-Moderator-Token`. **Change in any real use.** |
| `STORE_FILE` | `./store.json` | Public report store (also writes `./store.contacts.json` alongside for the minimised contact structure). |
| `AUDIT_FILE` | `./audit.json` | Append-only moderation audit trail. |
| `RATE_LIMIT_CAPACITY` | `30` | Token-bucket size per IP. |
| `RATE_LIMIT_REFILL_PER_SEC` | `1` | Bucket refill rate (tokens/sec). |

---

## Run it

```bash
npm install
npm test            # node --test — 10 tests, all green
PORT=8981 npm start # or: PORT=8981 node server.js
```

Data persists to `store.json` (+ `store.contacts.json`) and survives restarts.

---

## Limitations (honest)

This is a **runnable reference**, not a production deployment. Before real use it needs:

- **Real authentication & authorisation** — the single shared `X-Moderator-Token` is a
  stand-in. Real moderation needs per-user accounts, roles, and revocation.
- **A real database** — JSON-file persistence is fine for a demo and terrible for
  concurrency, backups, and scale. Move to Postgres/SQLite with proper transactions.
- **Abuse / Sybil resistance** — per-IP rate limiting and hash-based independence are
  trivially defeated by anyone with multiple IPs/SIMs. Real corroboration needs device
  attestation, reputation, and cross-checks against independent sources. Treat the
  `corroboration_hint` as a triage aid, never as truth.
- **Nigerian Cybercrimes Act (2015, as amended) legal review** — hosting user reports
  about violence and (even indirectly) about state actors carries real legal exposure
  in Nigeria. Get counsel before deploying.
- **Anonymity is limited by SIM–NIN linkage.** Nigeria mandates SIM registration tied
  to the National Identification Number. **App-level anonymity here protects reporters
  from *other users* and from *data leaks* — it does not protect against lawful
  intercept or a compelled telco disclosure.** Do not promise reporters more anonymity
  than the network can deliver, and minimise what you collect precisely because of
  this.
- **Responder loop** — publishing a verified incident is *not* a response. The Ushahidi
  lesson stands: a map is not a rescue. Any real deployment must define who acts on a
  verified report, or be explicit that it is situational awareness only.
