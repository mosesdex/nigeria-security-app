/**
 * sms.js — Africa's Talking-compatible inbound SMS keyword protocol.
 *
 * Keywords (case-insensitive, first token wins):
 *   NG <STATE>    short risk summary for a state
 *   SUB <STATE>   subscribe the sender to that state's alerts
 *   STOP          unsubscribe the sender
 *   HELP          usage
 *   <anything>    friendly fallback to HELP
 *
 * handleSms returns { to, message, ... } — the server persists nothing about the
 * message body; it just formats a reply and hands it to the mock/live sender.
 */

const data = require("./data");
const risk = require("./risk");
const store = require("./store");

const SAFE = "Reported ACLED (lower-bound), not live. Info only-call 112 for emergencies.";

function parseSms(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return { command: "", arg: "" };
  const m = text.match(/^(\S+)(?:\s+([\s\S]+))?$/);
  return { command: (m[1] || "").toUpperCase(), arg: (m[2] || "").trim() };
}

function reply(to, message, meta) {
  return Object.assign({ to, message }, meta || {});
}

function handleSms({ from = "", text = "" } = {}) {
  const { command, arg } = parseSms(text);

  switch (command) {
    case "NG": {
      const s = data.findState(arg);
      if (!s) return reply(from, "State not recognised. Send 'NG <state>' e.g. NG Borno, or HELP for usage.");
      const r = risk.riskForState(s);
      const w = s.windows.last12;
      return reply(from,
        `NG ${s.state} (${s.zone}): Risk ${r.label.toUpperCase()}. ` +
        `12mo reported ${w.fatalities} killed, ${w.events} events (thru ${data.latest.data_through}). ${SAFE}`);
    }
    case "SUB": {
      const s = data.findState(arg);
      if (!s) return reply(from, "Cannot subscribe: state not recognised. Send 'SUB <state>' e.g. SUB Zamfara.");
      store.subscribe(from, s.state);
      return reply(from,
        `Subscribed to ${s.state} alerts. Reply STOP to end. Info service; reported data; not emergency dispatch.`,
        { subscribed: s.state });
    }
    case "STOP": {
      const existed = store.unsubscribe(from);
      return reply(from,
        existed
          ? "You are unsubscribed from NG alerts. Reply SUB <state> to rejoin."
          : "No active subscription found. Reply SUB <state> to subscribe.",
        { unsubscribed: true });
    }
    case "HELP":
      return reply(from,
        "NG alerts: 'NG <state>'=risk summary; 'SUB <state>'=subscribe; 'STOP'=unsubscribe. " +
        "Info only (reported ACLED). Emergencies: call 112.");
    default:
      return reply(from,
        "Unknown command. Send HELP for usage. Commands: NG <state>, SUB <state>, STOP.");
  }
}

module.exports = { parseSms, handleSms };
