# Phase 3 — SMS / USSD / IVR Alert Service

The low-bandwidth channel of the Nigeria Security Platform. It reaches the rural
north, where only ~23% of communities have reliable internet, over the two
things that work on any phone: **USSD** (interactive `*xyz#` menus) and **SMS**
(keyword replies). The same risk model and data power the web dashboard and PWA,
so every channel tells one consistent story.

This is a real, runnable Node.js + Express service. Out of the box it runs in
**MOCK mode** — it never sends a real message and never makes an external call.

---

## What this is (and is not)

- It is an **information service**, not emergency dispatch. Every summary and
  alert states that figures are **reported ACLED data (lower bounds)** with the
  `data_through` month, and that live news is unverified. Emergencies are always
  pointed to **112** (Nigeria's emergency line).
- **Data minimisation:** the only thing stored about a person is
  `phoneNumber -> state` (the state they chose to follow) in
  `subscriptions.json`. No names, no message history, no location, no timestamps.
  See `store.js`.
- **No external calls at test time.** MOCK mode is the default and the only mode
  the tests exercise.

---

## Layout

| File | Responsibility |
|------|----------------|
| `server.js` | Express app: `/ussd`, `/sms`, `/health`, `/admin/broadcast`, and the `sendSms()` outbound abstraction |
| `ussd.js`   | USSD menu tree (pure function of the accumulating `text` field) |
| `sms.js`    | SMS keyword protocol (`NG`, `SUB`, `STOP`, `HELP`) |
| `risk.js`   | Shared risk model — documented fatality bands, reused across channels |
| `data.js`   | Read-only loader for `../data/*.json` (never writes) |
| `store.js`  | Subscription store — phone→state only |
| `test.js`   | `node --test` suite (no deps, temp files, no network) |

Reads the processed datasets at `../data/` (`states.json`, `lga.json`,
`latest.json`, `news.json`). It **never** modifies them.

---

## Run it

```bash
cd sms-service
npm install
npm start            # listens on :8971 (override with PORT)
npm test             # node --test, 14 tests, no network
```

`GET /health`:

```bash
curl localhost:8971/health
# {"status":"ok","data_through":"2026-07","states":37,"subscribers":0}
```

---

## USSD flow (simulating the Africa's Talking gateway)

AT posts a form body with `sessionId`, `phoneNumber`, and an **accumulating**
`text` field: `""` on the first screen, then `"1"`, then `"1*2"`, etc. The
service replies in plain text with `CON ...` (expect more input) or `END ...`
(end session). Menus stay within the ~182-char USSD screen budget; long LGA
lists paginate with `0. More`.

Menu tree:

```
Main
 1 Check my state   -> zone -> state -> risk summary (END)
 2 Check an LGA      -> zone -> state -> LGA list (paginated) -> LGA summary (END)
 3 National summary  (END)
 4 Subscribe         -> zone -> state -> confirm -> stored (END)
 5 About             (END)
```

Walk it with curl (each call is one keypress deeper):

```bash
curl -d "sessionId=s1&phoneNumber=2348001&text="       localhost:8971/ussd  # main menu
curl -d "sessionId=s1&phoneNumber=2348001&text=1"      localhost:8971/ussd  # zones
curl -d "sessionId=s1&phoneNumber=2348001&text=1*2"    localhost:8971/ussd  # North East states
curl -d "sessionId=s1&phoneNumber=2348001&text=1*2*3"  localhost:8971/ussd  # Borno summary (END)

curl -d "sessionId=s2&phoneNumber=2348002&text=2*2*3"   localhost:8971/ussd # Borno LGAs, page 1
curl -d "sessionId=s2&phoneNumber=2348002&text=2*2*3*0" localhost:8971/ussd # page 2 (0 = More)
curl -d "sessionId=s2&phoneNumber=2348002&text=2*2*3*1" localhost:8971/ussd # LGA #1 summary (END)

# Subscribe. Use --data-urlencode for the leading "+" (a bare + decodes to space).
curl --data-urlencode "phoneNumber=+2348004" --data-urlencode "sessionId=s4" \
     --data-urlencode "text=4*2*3*1" localhost:8971/ussd
```

Example `END` screen:

```
END Borno, North East
Risk: SEVERE
12mo reported: 5883 killed, 1266 events
Thru 2026-07. Reported ACLED data (lower-bound), not live/verified.
```

---

## SMS flow (simulating the AT inbound-SMS webhook)

AT posts `from` and `text`. The service parses the first token as a keyword and
returns JSON; the reply text is handed to `sendSms()` (MOCK by default). Use
`--data-urlencode` so `+` in the number survives.

```bash
curl --data-urlencode "from=+2348010" --data-urlencode "text=NG Borno"     localhost:8971/sms
curl --data-urlencode "from=+2348011" --data-urlencode "text=SUB Zamfara"  localhost:8971/sms
curl --data-urlencode "from=+2348011" --data-urlencode "text=STOP"         localhost:8971/sms
curl --data-urlencode "from=+2348010" --data-urlencode "text=HELP"         localhost:8971/sms
```

Keywords (case-insensitive): `NG <state>` risk summary · `SUB <state>` subscribe
· `STOP` unsubscribe · `HELP` usage · anything else → guidance. Aliases such as
`FCT`/`Abuja` and multi-word states (`Cross River`, `Akwa Ibom`) are recognised.

Example reply body:

```
NG Borno (North East): Risk SEVERE. 12mo reported 5883 killed, 1266 events
(thru 2026-07). Reported ACLED (lower-bound), not live. Info only-call 112 for emergencies.
```

---

## Admin broadcast (simulated)

`POST /admin/broadcast` is gated by an `X-Admin-Token` header. It returns the
subscriber numbers that **would** receive a message for a state and logs a
simulated send — it never actually sends. Default dev token:
**`ng-admin-dev-token`** (override with the `ADMIN_TOKEN` env var; set a real
secret before any deployment).

```bash
curl -H "X-Admin-Token: ng-admin-dev-token" -H "Content-Type: application/json" \
  -d '{"state":"Borno","message":"Curfew reported. Stay indoors where possible."}' \
  localhost:8971/admin/broadcast
```

The service appends the standard reported-data / call-112 disclaimer to every
broadcast automatically.

---

## Risk model (`risk.js`)

Input is a state's or LGA's **last-12-month reported fatalities** (ACLED lower
bound). Bands — documented in one place and reused across every channel:

| reported fatalities (12mo) | level | label |
|---|---|---|
| 0 | 0 | None |
| 1 – 49 | 1 | Low |
| 50 – 299 | 2 | Elevated |
| 300 – 999 | 3 | High |
| 1000+ | 4 | Severe |

These are a communication aid for how much caution to take, **not** a prediction
and **not** an emergency signal. Thresholds are conservative and round so the
top band stays rare (Nigeria's worst-hit states dwarf the rest).

---

## MOCK mode vs. going live

`sendSms(to, message)` in `server.js` is the single outbound path. Credentials
are read from env and **never hardcoded**.

- **MOCK mode (default):** no telco credentials present → logs to console and
  appends to `outbox.json`, sends nothing. Safe for demos, tests, and CI.
- **LIVE mode:** if credentials are present the code takes the live branch. The
  live branch is a **clearly marked stub** — it logs intent but does not emit
  network traffic, because going live needs more than code (see below).

Environment variables for a real deployment:

```
PORT=8971
ADMIN_TOKEN=<strong secret>

# Africa's Talking (primary path — best USSD + local SMS coverage in Nigeria)
AT_API_KEY=<key>
AT_USERNAME=<username>
AT_SENDER_ID=<registered alphanumeric or short code>

# Twilio (alternative for SMS; no USSD)
TWILIO_ACCOUNT_SID=<sid>
TWILIO_AUTH_TOKEN=<token>
TWILIO_FROM=<number>

# Optional overrides
DATA_DIR=../data
SUBS_FILE=./subscriptions.json
OUTBOX_FILE=./outbox.json
```

### How the code maps to a real Africa's Talking setup

1. Create an AT account, fund it, and register a **USSD service code**
   (e.g. `*XYZ#`). Point its callback at `POST https://<host>/ussd`.
2. Register an **SMS short code / alphanumeric sender ID** and point the inbound
   callback at `POST https://<host>/sms`. Outbound then uses the AT messaging
   API inside `sendSms()`.
3. Set `AT_API_KEY`, `AT_USERNAME`, `AT_SENDER_ID` and wire the live branch of
   `sendSms()` to the AT messaging endpoint.

### Production-ready vs. still needs a contract

**Ready in this repo:** the full USSD menu tree, the SMS keyword protocol, the
shared risk model, subscription storage, health checks, the admin-broadcast
audience query, MOCK-mode sending, and the test suite.

**Not code — needs a real agreement before you can send a single message:**

- A **telco / aggregator contract** (Africa's Talking, or a direct MNO
  agreement with MTN/Airtel/Glo/9mobile) for a USSD code and SMS routes.
- A **registered sender ID / short code** — Nigeria requires pre-registration;
  unregistered alphanumeric senders are blocked.
- **NCC compliance:** DND (Do-Not-Disturb) handling, honouring `STOP` (already
  implemented at the app layer), clear opt-in for `SUB`, and content rules for
  bulk messaging.
- **Data protection (NDPA 2023):** a lawful basis for holding subscriber
  numbers, retention limits, and a deletion path. The store is already minimised
  to phone→state to keep this footprint as small as possible.
- Hardening for a real deployment: a real datastore instead of a JSON file,
  rate limiting, per-partner admin tokens, and delivery-report handling.

---

## IVR (voice) — planned, same brain

The service name includes IVR because the same menu tree in `ussd.js` maps
directly onto a voice call: Africa's Talking Voice posts to a `/voice` webhook
and expects an XML response (`<GetDigits>` / `<Say>`), where DTMF keypresses
replace USSD `text` segments. The risk model and data helpers are already
channel-agnostic, so adding `/voice` is a presentation layer over the existing
flows — deferred until a voice number is provisioned.
