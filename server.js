/**
 * Nigeria Security — the app.
 *
 * A single Express server that IS the product: it serves the dashboard (root),
 * the community-reporting UI, the mobile PWA, and the data-status page, and
 * mounts the reporting + SMS services as live APIs.
 *
 * This is the app only — the research/pitch material (the "startup document")
 * lives in a separate project.
 */
const path = require("path");
const express = require("express");

const ROOT = __dirname;
const DATA = path.join(ROOT, "data");

const { createApp: createReportingApp } = require("./reporting-api/server");
const { app: smsApp } = require("./sms-service/server");

function createServer(options = {}) {
  const app = express();
  app.disable("x-powered-by");

  // Live APIs
  const reporting = createReportingApp({
    storeFile: options.storeFile || path.join(ROOT, "store.json"),
    auditFile: options.auditFile || path.join(ROOT, "audit.json"),
    moderatorToken: options.moderatorToken || process.env.MODERATOR_TOKEN || "dev-moderator-token",
  });
  app.use("/api", reporting);       // /api/reports, /api/moderation/*, /api/stats, /api/health
  app.use("/sms-api", smsApp);      // /sms-api/ussd, /sms-api/sms, /sms-api/health

  // Read-only data + status
  const send = (res, file) => res.sendFile(path.join(DATA, file));
  app.get("/api/data/states", (_q, r) => send(r, "states.json"));
  app.get("/api/data/lga", (_q, r) => send(r, "lga.json"));
  app.get("/api/data/national", (_q, r) => send(r, "national_timeseries.json"));
  app.get("/api/data/latest", (_q, r) => send(r, "latest.json"));
  app.get("/api/data/news", (_q, r) => send(r, "news.json"));
  app.get("/api/data/health", (_q, r) => send(r, "source-health.json"));
  app.get("/api/data/ingestion", (_q, r) => send(r, "ingestion-status.json"));

  app.get("/api/status", (_q, res) => {
    try {
      const latest = require(path.join(DATA, "latest.json"));
      let ingestion = null, health = null;
      try { ingestion = require(path.join(DATA, "ingestion-status.json")); } catch {}
      try { health = require(path.join(DATA, "source-health.json")); } catch {}
      res.json({
        ok: true,
        data_through: latest.data_through,
        national: latest.national,
        sources_up: health ? (health.summary.live || 0) : null,
        sources_total: health ? health.probed : null,
        live_connectors: ingestion ? ingestion.ingestion.live_ok : null,
        generated: ingestion ? ingestion.generated_utc : null,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  });

  // Static frontend. Root = the dashboard (index.html).
  app.use(express.static(ROOT, { extensions: ["html"] }));

  return app;
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 8090;
  createServer().listen(PORT, () => {
    console.log(`Nigeria Security app → http://localhost:${PORT}`);
    console.log(`  /            dashboard`);
    console.log(`  /community/  report an incident (live)`);
    console.log(`  /mobile-pwa/ mobile app`);
    console.log(`  /data-status/ source health & provenance`);
  });
}

module.exports = { createServer };
