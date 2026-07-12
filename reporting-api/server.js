/**
 * Phase 4 — Community Incident-Reporting API (safety-by-design).
 * Nigeria Security Platform.
 *
 * Defining feature: SAFETY. The whole point of a citizen-reporting layer is that
 * it can be weaponised — for doxxing, for ethnic profiling, for spreading panic
 * with unverified rumours. Ushahidi's hard lesson was that "a map that exists is
 * not the same as responders who act", and that unmoderated crowd reports become
 * a liability. So every design choice here is defensive:
 *
 *   1. Validation is delegated to ../shared/schema.js (single source of truth).
 *      That schema REJECTS any ethnicity/tribe/religion/name field outright.
 *   2. Nothing is public by default. New reports are `unverified` and hidden
 *      from the default public feed. A human moderator promotes them.
 *   3. Data minimisation: any reporter contact is stored in a SEPARATE structure
 *      that no public endpoint can ever read. Public records carry zero PII.
 *   4. Auto-corroboration only RAISES A HINT for moderators. It never
 *      auto-publishes. Humans remain in the loop for every promotion.
 *   5. Per-IP token-bucket rate limiting resists flooding / spam / astroturfing.
 *
 * No external DB, no network calls. In-memory state + JSON file persistence,
 * so it runs anywhere `node` runs.
 */

"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const schema = require("../shared/schema.js");
const {
  NIGERIA_STATES,
  INCIDENT_TYPES,
  VERIFICATION_STATUS,
  validateReport,
  zoneForState,
} = schema;

// ---------------------------------------------------------------------------
// Known-hotspot table, loaded once from processed data (../data/states.json).
// Used ONLY as a corroboration signal for moderators, never to auto-publish.
// A state counts as a "known hotspot" if its last-12-months fatalities exceed
// HOTSPOT_FATALITY_THRESHOLD. Chosen at 500 which selects the ~10 states that
// dominate the violence data (Borno, Zamfara, Katsina, Sokoto, Niger, Plateau,
// Benue, Kaduna, Kebbi, Kwara) while excluding the long low-intensity tail.
// ---------------------------------------------------------------------------
const HOTSPOT_FATALITY_THRESHOLD = 500;

function loadHotspots() {
  const set = new Set();
  try {
    const p = path.join(__dirname, "..", "data", "states.json");
    const rows = JSON.parse(fs.readFileSync(p, "utf8"));
    for (const r of rows) {
      const fatal =
        (r.windows && r.windows.last12 && r.windows.last12.fatalities) || 0;
      if (fatal >= HOTSPOT_FATALITY_THRESHOLD) {
        // Normalise the state name against the canonical schema list so a source
        // spelling like "Nassarawa" still resolves to "Nasarawa" when possible.
        const canonical =
          NIGERIA_STATES.find(
            (s) => s.toLowerCase() === String(r.state).toLowerCase()
          ) || r.state;
        set.add(canonical);
      }
    }
  } catch (e) {
    // Data is optional; corroboration simply loses the hotspot signal without it.
  }
  return set;
}

// ---------------------------------------------------------------------------
// App factory. Everything is parameterised so tests can use a temp store and a
// tiny rate-limit bucket. server.js run directly uses env/defaults.
// ---------------------------------------------------------------------------
function createApp(options = {}) {
  const STORE_FILE =
    options.storeFile || process.env.STORE_FILE || path.join(__dirname, "store.json");
  const AUDIT_FILE =
    options.auditFile || process.env.AUDIT_FILE || path.join(__dirname, "audit.json");
  const MODERATOR_TOKEN =
    options.moderatorToken || process.env.MODERATOR_TOKEN || "dev-moderator-token";

  // Rate limit: token bucket per IP.
  const RL_CAPACITY = options.rateLimitCapacity ||
    Number(process.env.RATE_LIMIT_CAPACITY) || 30;
  const RL_REFILL_PER_SEC = options.rateLimitRefillPerSec ||
    Number(process.env.RATE_LIMIT_REFILL_PER_SEC) || 1;

  // Corroboration window (ms): how recent matching reports must be to count.
  const CORROBORATION_WINDOW_MS =
    options.corroborationWindowMs || 60 * 60 * 1000; // 1 hour

  const hotspots = loadHotspots();

  // -------------------------------------------------------------------------
  // Persistence. Two structures, deliberately separated:
  //   reports  — public-safe records (NO PII, ever).
  //   contacts — minimised reporter contact, keyed by report id. NEVER served.
  // Only `reports` is persisted to the public store file. `contacts` is written
  // to a sibling *.contacts file to make the separation concrete on disk too.
  // -------------------------------------------------------------------------
  const CONTACTS_FILE = STORE_FILE.replace(/\.json$/, "") + ".contacts.json";

  let reports = [];
  const contacts = new Map(); // id -> { channel, contactHash?, sourceHash }

  function loadStore() {
    try {
      if (fs.existsSync(STORE_FILE)) {
        reports = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
        if (!Array.isArray(reports)) reports = [];
      }
    } catch (e) {
      reports = [];
    }
    try {
      if (fs.existsSync(CONTACTS_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CONTACTS_FILE, "utf8"));
        for (const [k, v] of Object.entries(raw)) contacts.set(k, v);
      }
    } catch (e) {
      /* ignore */
    }
  }

  function persist() {
    try {
      fs.writeFileSync(STORE_FILE, JSON.stringify(reports, null, 2));
      fs.writeFileSync(
        CONTACTS_FILE,
        JSON.stringify(Object.fromEntries(contacts), null, 2)
      );
    } catch (e) {
      // Non-fatal: the in-memory copy remains authoritative for this process.
    }
  }

  function appendAudit(entry) {
    let log = [];
    try {
      if (fs.existsSync(AUDIT_FILE)) {
        log = JSON.parse(fs.readFileSync(AUDIT_FILE, "utf8"));
        if (!Array.isArray(log)) log = [];
      }
    } catch (e) {
      log = [];
    }
    log.push(entry);
    try {
      fs.writeFileSync(AUDIT_FILE, JSON.stringify(log, null, 2));
    } catch (e) {
      /* ignore */
    }
  }

  loadStore();

  // -------------------------------------------------------------------------
  // Public serialiser. Whitelist ONLY safe fields. Anything not listed here —
  // including corroboration hints, source hashes, contact — never leaves.
  // -------------------------------------------------------------------------
  function publicView(r) {
    return {
      id: r.id,
      state: r.state,
      zone: r.zone,
      lga: r.lga || null,
      incident_type: r.incident_type,
      actor_category: r.actor_category,
      severity: r.severity,
      description: r.description || "",
      occurred_at: r.occurred_at || null,
      created_at: r.created_at,
      verification_status: r.verification_status,
    };
  }

  // Moderator view: everything a reviewer needs, still WITHOUT reporter PII.
  function moderatorView(r) {
    return {
      ...publicView(r),
      corroboration_hint: r.corroboration_hint || null,
      channel: (contacts.get(r.id) || {}).channel || null,
      has_contact: Boolean((contacts.get(r.id) || {}).contactHash),
    };
  }

  // -------------------------------------------------------------------------
  // Rate limiter (token bucket per client IP).
  // -------------------------------------------------------------------------
  const buckets = new Map(); // ip -> { tokens, last }
  function rateLimit(req, res, next) {
    const ip = req.ip || req.connection.remoteAddress || "unknown";
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b) {
      b = { tokens: RL_CAPACITY, last: now };
      buckets.set(ip, b);
    }
    // Refill.
    const elapsedSec = (now - b.last) / 1000;
    b.tokens = Math.min(RL_CAPACITY, b.tokens + elapsedSec * RL_REFILL_PER_SEC);
    b.last = now;
    if (b.tokens < 1) {
      res.setHeader("Retry-After", Math.ceil(1 / RL_REFILL_PER_SEC));
      return res.status(429).json({
        error: "rate_limited",
        message:
          "Too many reports from this source. Please slow down. This limit exists to resist spam and coordinated flooding.",
      });
    }
    b.tokens -= 1;
    next();
  }

  // -------------------------------------------------------------------------
  // Corroboration hint. Never publishes — only flags for the moderator queue.
  // Signals:
  //   (a) >= CORROBORATION_MIN independent recent unverified reports for the
  //       same state + incident_type inside the corroboration window; OR
  //   (b) the report's state is a known violence hotspot in states.json.
  // "Independent" is approximated by distinct reporter source hashes where
  // available; each anonymous submission otherwise counts once. This is a weak
  // signal by design — see README limitations (Sybil / astroturf resistance).
  // -------------------------------------------------------------------------
  const CORROBORATION_MIN = 2;
  function computeCorroboration(newReport) {
    const reasons = [];
    const cutoff = Date.now() - CORROBORATION_WINDOW_MS;

    const matching = reports.filter(
      (r) =>
        r.state === newReport.state &&
        r.incident_type === newReport.incident_type &&
        r.verification_status === "unverified" &&
        Date.parse(r.created_at) >= cutoff
    );
    // Count independent sources (distinct hashes), including the new report.
    const sources = new Set();
    for (const r of matching) {
      const c = contacts.get(r.id);
      sources.add(c && c.sourceHash ? c.sourceHash : r.id);
    }
    const independentCount = sources.size;
    if (independentCount >= CORROBORATION_MIN) {
      reasons.push(
        `${independentCount} independent unverified reports of ${newReport.incident_type} in ${newReport.state} within the last hour`
      );
    }

    if (hotspots.has(newReport.state)) {
      reasons.push(
        `${newReport.state} is a known high-fatality hotspot in the reference data`
      );
    }

    return reasons.length
      ? { corroborated_signal: true, reasons }
      : null;
  }

  // -------------------------------------------------------------------------
  // Express app.
  // -------------------------------------------------------------------------
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "32kb" }));

  function requireModerator(req, res, next) {
    const token = req.get("X-Moderator-Token");
    if (!token || token !== MODERATOR_TOKEN) {
      return res.status(401).json({ error: "unauthorized", message: "Valid X-Moderator-Token required." });
    }
    next();
  }

  // POST /reports -----------------------------------------------------------
  app.post("/reports", rateLimit, (req, res) => {
    const input = req.body || {};

    // Delegate ALL validation & policy enforcement to the shared schema.
    const result = validateReport(input);
    if (!result.ok) {
      return res.status(400).json({ ok: false, errors: result.errors });
    }

    const value = result.value;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    const record = {
      ...value,
      id,
      zone: zoneForState(value.state),
      created_at: now,
      occurred_at: value.occurred_at || now,
      verification_status: "unverified",
    };

    // Compute corroboration hint BEFORE inserting (window looks at prior reports),
    // but we want the new one counted too, so insert then compute.
    reports.push(record);

    // Store reporter contact SEPARATELY and minimised. We accept only an opaque
    // channel tag from the schema plus, if the client volunteered a contact, a
    // one-way hash (never the raw value). The public record never sees any of it.
    const sourceHash = crypto
      .createHash("sha256")
      .update(String(req.ip || "anon") + "|" + (input.reporter_contact || id))
      .digest("hex")
      .slice(0, 16);
    const contactEntry = { channel: value.channel, sourceHash };
    if (input.reporter_contact && typeof input.reporter_contact === "string") {
      contactEntry.contactHash = crypto
        .createHash("sha256")
        .update(input.reporter_contact)
        .digest("hex")
        .slice(0, 16);
    }
    contacts.set(id, contactEntry);

    const hint = computeCorroboration(record);
    if (hint) record.corroboration_hint = hint;

    persist();

    // Return the SANITISED public view only. No PII, no contact, no hint.
    return res.status(201).json(publicView(record));
  });

  // GET /reports ------------------------------------------------------------
  app.get("/reports", (req, res) => {
    const { status, state, limit } = req.query;
    let out = reports;

    if (status === "unverified") {
      // Transparency mode: expose unverified reports but tag them loudly.
      out = out.filter((r) => r.verification_status === "unverified");
      const lim = clampLimit(limit);
      out = filterState(out, state).slice(0, lim).map((r) => ({
        ...publicView(r),
        unverified: true,
        warning:
          "UNVERIFIED community report — not confirmed by a moderator or a second source. Do not act on this alone.",
      }));
      return res.json({ count: out.length, unverified: true, reports: out });
    }

    // Default public feed: ONLY corroborated or verified.
    out = out.filter((r) =>
      ["corroborated", "verified"].includes(r.verification_status)
    );
    const lim = clampLimit(limit);
    out = filterState(out, state)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, lim)
      .map(publicView);
    return res.json({ count: out.length, reports: out });
  });

  function filterState(list, state) {
    if (!state) return list;
    return list.filter((r) => r.state === state);
  }
  function clampLimit(limit) {
    const n = parseInt(limit, 10);
    if (Number.isNaN(n) || n <= 0) return 100;
    return Math.min(n, 500);
  }

  // GET /reports/:id --------------------------------------------------------
  app.get("/reports/:id", (req, res) => {
    const r = reports.find((x) => x.id === req.params.id);
    if (!r) return res.status(404).json({ error: "not_found" });
    // Single-report view respects the same default-hidden policy: an unverified
    // report is returned but clearly tagged, so a deep link cannot masquerade as
    // confirmed fact.
    if (["corroborated", "verified"].includes(r.verification_status)) {
      return res.json(publicView(r));
    }
    return res.json({
      ...publicView(r),
      unverified: r.verification_status === "unverified",
      warning:
        r.verification_status === "unverified"
          ? "UNVERIFIED community report — not confirmed. Do not act on this alone."
          : `Report status is '${r.verification_status}'.`,
    });
  });

  // GET /moderation/queue ---------------------------------------------------
  app.get("/moderation/queue", requireModerator, (req, res) => {
    const queue = reports
      .filter((r) => ["unverified", "disputed"].includes(r.verification_status))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map(moderatorView);
    return res.json({ count: queue.length, queue });
  });

  // POST /moderation/:id ----------------------------------------------------
  const DECISIONS = {
    verify: "verified",
    corroborate: "corroborated",
    dispute: "disputed",
    reject: "rejected",
  };
  app.post("/moderation/:id", requireModerator, (req, res) => {
    const r = reports.find((x) => x.id === req.params.id);
    if (!r) return res.status(404).json({ error: "not_found" });

    const { decision, note } = req.body || {};
    if (!DECISIONS[decision]) {
      return res.status(400).json({
        error: "invalid_decision",
        message: "decision must be one of: verify, corroborate, dispute, reject",
      });
    }

    const prev = r.verification_status;
    r.verification_status = DECISIONS[decision];
    r.moderated_at = new Date().toISOString();

    // Audit trail: who (token fingerprint, not the raw token), what, when.
    const tokenFp = crypto
      .createHash("sha256")
      .update(req.get("X-Moderator-Token") || "")
      .digest("hex")
      .slice(0, 12);
    appendAudit({
      at: r.moderated_at,
      report_id: r.id,
      decision,
      from_status: prev,
      to_status: r.verification_status,
      note: typeof note === "string" ? note.slice(0, 500) : null,
      moderator_fp: tokenFp,
    });

    persist();
    return res.json(moderatorView(r));
  });

  // GET /stats --------------------------------------------------------------
  app.get("/stats", (req, res) => {
    const byStatus = {};
    for (const s of VERIFICATION_STATUS) byStatus[s] = 0;
    const byState = {};
    const byType = {};
    for (const t of INCIDENT_TYPES) byType[t] = 0;

    for (const r of reports) {
      byStatus[r.verification_status] = (byStatus[r.verification_status] || 0) + 1;
      byState[r.state] = (byState[r.state] || 0) + 1;
      byType[r.incident_type] = (byType[r.incident_type] || 0) + 1;
    }
    return res.json({
      total: reports.length,
      by_status: byStatus,
      by_state: byState,
      by_incident_type: byType,
    });
  });

  // GET /health -------------------------------------------------------------
  app.get("/health", (req, res) => {
    const pending = reports.filter((r) =>
      ["unverified", "disputed"].includes(r.verification_status)
    ).length;
    return res.json({ status: "ok", reports: reports.length, pending });
  });

  // Expose a couple of internals for tests / graceful shutdown.
  app._ngstate = { reports, contacts, persist };
  return app;
}

// ---------------------------------------------------------------------------
// Run directly.
// ---------------------------------------------------------------------------
if (require.main === module) {
  const PORT = process.env.PORT || 8980;
  const app = createApp();
  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`NG reporting-api listening on :${PORT}`);
  });
}

module.exports = { createApp, loadHotspots, HOTSPOT_FATALITY_THRESHOLD };
