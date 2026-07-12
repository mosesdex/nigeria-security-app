/**
 * server.js — Phase 3 SMS/USSD alert service for the Nigeria Security Platform.
 *
 * Endpoints (Africa's Talking-compatible where noted):
 *   POST /ussd            USSD webhook  -> CON/END plain text
 *   POST /sms             inbound SMS webhook -> JSON, replies via sendSms()
 *   GET  /health          liveness + data freshness
 *   POST /admin/broadcast simulate a targeted broadcast (X-Admin-Token gated)
 *
 * sendSms(to, message) is the single outbound abstraction. With NO telco
 * credentials in the environment it runs in MOCK mode: it logs and appends to
 * outbox.json and sends nothing. This is the DEFAULT and the only mode exercised
 * by tests. Real Africa's Talking / Twilio wiring is intentionally left as a clearly
 * marked stub — going live needs a telco/aggregator contract and a registered
 * sender ID (see README), not just code.
 */

const express = require("express");
const fs = require("fs");
const path = require("path");

const data = require("./data");
const store = require("./store");
const { handleUssd } = require("./ussd");
const { handleSms } = require("./sms");

const app = express();
app.use(express.urlencoded({ extended: false })); // AT posts form-encoded
app.use(express.json());

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "ng-admin-dev-token";

function outboxFile() {
  return process.env.OUTBOX_FILE || path.join(__dirname, "outbox.json");
}

/**
 * The ONE outbound send path. Credentials are read from env, never hardcoded.
 * Without them we are in MOCK mode (default): record intent, send nothing.
 */
function sendSms(to, message) {
  const hasAT = !!(process.env.AT_API_KEY && process.env.AT_USERNAME);
  const hasTwilio = !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
  const live = hasAT || hasTwilio;

  const record = { to, message, at: new Date().toISOString(), mode: live ? "live" : "mock" };

  if (live) {
    // PRODUCTION INTEGRATION POINT — deliberately not wired in this build.
    // With a real contract you would POST here, e.g. Africa's Talking:
    //   POST https://api.africastalking.com/version1/messaging
    //   headers: { apiKey: process.env.AT_API_KEY }
    //   body:    { username, to, from: <registered sender ID>, message }
    // We record intent but do not emit network traffic without real credentials.
    console.log(`[sendSms:live-STUB] would send to ${to}: ${message}`);
  } else {
    console.log(`[sendSms:mock] -> ${to}: ${message}`);
  }

  // Persist to outbox (best-effort) so a mock deployment is inspectable.
  let outbox = [];
  try { outbox = JSON.parse(fs.readFileSync(outboxFile(), "utf8")); } catch (_) { /* new file */ }
  outbox.push(record);
  try { fs.writeFileSync(outboxFile(), JSON.stringify(outbox, null, 2)); } catch (_) { /* non-fatal */ }

  return record;
}

// --- USSD ------------------------------------------------------------------
app.post("/ussd", (req, res) => {
  const { sessionId = "", phoneNumber = "", text = "" } = req.body || {};
  const out = handleUssd({ sessionId, phoneNumber, text });
  res.set("Content-Type", "text/plain").send(out);
});

// --- inbound SMS -----------------------------------------------------------
app.post("/sms", (req, res) => {
  const from = req.body.from || req.body.phoneNumber || "";
  const text = req.body.text || req.body.message || "";
  const result = handleSms({ from, text });
  const send = sendSms(result.to || from, result.message); // reply via mock/live
  res.json({ status: "ok", to: result.to || from, reply: result.message, send });
});

// --- health ----------------------------------------------------------------
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    data_through: data.latest.data_through,
    states: data.states.length,
    subscribers: store.count(),
  });
});

// --- admin broadcast (simulated) -------------------------------------------
app.post("/admin/broadcast", (req, res) => {
  if (req.get("X-Admin-Token") !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "unauthorized" });
  }
  const { state, message } = req.body || {};
  if (!state || !message) {
    return res.status(400).json({ error: "state and message are required" });
  }
  const s = data.findState(state);
  if (!s) return res.status(400).json({ error: `unknown state: ${state}` });

  const recipients = store.subscribersFor(s.state);
  const full = message +
    " [Reported ACLED data, not live/verified. Info only; call 112 for emergencies.]";
  const sends = recipients.map((to) => sendSms(to, full)); // MOCK: nothing leaves

  console.log(`[broadcast] state=${s.state} recipients=${recipients.length} (simulated)`);
  res.json({
    state: s.state,
    count: recipients.length,
    recipients,
    message: full,
    simulated: true,
    sends,
  });
});

if (require.main === module) {
  const PORT = process.env.PORT || 8971;
  app.listen(PORT, () => {
    console.log(`SMS/USSD service listening on :${PORT} (data through ${data.latest.data_through})`);
    console.log(`Outbound mode: ${(process.env.AT_API_KEY && process.env.AT_USERNAME) ||
      (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) ? "LIVE (stub)" : "MOCK"}`);
  });
}

module.exports = { app, sendSms };
