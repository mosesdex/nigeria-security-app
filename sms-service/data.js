/**
 * data.js — read-only loader for the processed platform datasets.
 *
 * Loads the shared JSON produced by the data pipeline (../data). NOTHING here
 * writes to those files. Everything downstream (USSD/SMS handlers, /health) reads
 * through the helpers below so state-name matching is consistent across channels.
 */

const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8"));
}

const states = readJson("states.json"); // 37 state objects
const lgas = readJson("lga.json");      // ~679 LGA objects
const latest = readJson("latest.json"); // national roll-up + data_through
let news = { articles: [] };
try { news = readJson("news.json"); } catch (_) { /* optional */ }

// Fixed display order for the six geopolitical zones.
const ZONE_ORDER = [
  "North Central", "North East", "North West",
  "South East", "South South", "South West",
];

function norm(x) {
  return String(x == null ? "" : x).trim().toLowerCase().replace(/\s+/g, " ");
}

// Name -> state object lookup, plus common aliases citizens might text.
const byName = {};
for (const s of states) byName[norm(s.state)] = s;

const ALIASES = {
  "fct": "Federal Capital Territory",
  "abuja": "Federal Capital Territory",
  "nasarawa": "Nassarawa",   // dataset spells it "Nassarawa"
  "akwa-ibom": "Akwa Ibom",
  "cross-river": "Cross River",
};

function findState(name) {
  const n = norm(name);
  if (!n) return null;
  if (byName[n]) return byName[n];
  const alias = ALIASES[n];
  if (alias && byName[norm(alias)]) return byName[norm(alias)];
  return null;
}

function zones() {
  return ZONE_ORDER.filter((z) => states.some((s) => s.zone === z));
}

function statesInZone(zone) {
  return states
    .filter((s) => s.zone === zone)
    .sort((a, b) => a.state.localeCompare(b.state));
}

function lgasInState(stateName) {
  return lgas
    .filter((l) => norm(l.state) === norm(stateName))
    .sort((a, b) => a.lga.localeCompare(b.lga));
}

module.exports = {
  states, lgas, latest, news,
  norm, findState, zones, statesInZone, lgasInState,
};
