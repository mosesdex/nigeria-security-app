/**
 * store.js — subscription store.
 *
 * DATA MINIMISATION BY DESIGN: the only thing persisted is a mapping of
 *   phoneNumber -> state
 * Nothing else. No names, no message history, no timestamps, no location beyond
 * the state the user themselves chose to follow. This is the entire record we
 * keep about a subscriber, and it is what a broadcast needs and no more.
 *
 * The file path is resolved on every call (not cached) so tests can point
 * SUBS_FILE at a temp file without reloading the module.
 */

const fs = require("fs");
const path = require("path");

function file() {
  return process.env.SUBS_FILE || path.join(__dirname, "subscriptions.json");
}

function norm(x) {
  return String(x == null ? "" : x).trim().toLowerCase();
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch (_) {
    return {};
  }
}

function save(map) {
  fs.writeFileSync(file(), JSON.stringify(map, null, 2));
}

function subscribe(phone, state) {
  const m = load();
  m[phone] = state;         // phone -> state, nothing else
  save(m);
  return m;
}

function unsubscribe(phone) {
  const m = load();
  const existed = Object.prototype.hasOwnProperty.call(m, phone);
  delete m[phone];
  save(m);
  return existed;
}

function subscribersFor(state) {
  const m = load();
  return Object.keys(m).filter((p) => norm(m[p]) === norm(state));
}

function count() {
  return Object.keys(load()).length;
}

function all() {
  return load();
}

module.exports = { file, load, save, subscribe, unsubscribe, subscribersFor, count, all };
