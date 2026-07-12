/**
 * ussd.js — Africa's Talking-compatible USSD menu tree.
 *
 * AT posts an accumulating `text` field: "" on the first screen, "1" after the
 * first choice, "1*2" after the second, and so on. The handler is a PURE function
 * of (sessionId, phoneNumber, text): it derives the whole navigation state from
 * `text`, so it is trivially testable and stateless between requests (AT keeps the
 * session; we keep nothing per-session).
 *
 * Reply protocol:
 *   "CON <text>"  -> show text, expect more input
 *   "END <text>"  -> show text, end session
 *
 * We keep each screen well under the ~182-char USSD limit and paginate the long
 * LGA lists ("0" = More).
 */

const data = require("./data");
const risk = require("./risk");
const store = require("./store");

const PAGE = 6; // LGAs per USSD page — keeps each screen inside the char budget
const DISCLAIMER = "Reported ACLED data (lower-bound), not live/verified.";

const con = (s) => "CON " + s;
const end = (s) => "END " + s;

function mainMenu() {
  return con(
    "NG Security Alerts\n" +
    "1. Check my state\n" +
    "2. Check an LGA\n" +
    "3. National summary\n" +
    "4. Subscribe to alerts\n" +
    "5. About"
  );
}

function zoneList(prompt) {
  const zs = data.zones();
  return con(prompt + "\n" + zs.map((z, i) => `${i + 1}. ${z}`).join("\n"));
}

function stateList(prompt, zone) {
  const ss = data.statesInZone(zone);
  return con(prompt + "\n" + ss.map((s, i) => `${i + 1}. ${s.state}`).join("\n"));
}

function pickZone(token) {
  const zs = data.zones();
  const i = parseInt(token, 10) - 1;
  return i >= 0 && i < zs.length ? zs[i] : null;
}

function pickFromList(arr, token) {
  const i = parseInt(token, 10) - 1;
  return i >= 0 && i < arr.length ? arr[i] : null;
}

function stateSummary(s) {
  const r = risk.riskForState(s);
  const w = s.windows.last12;
  return `${s.state}, ${s.zone}\n` +
    `Risk: ${r.label.toUpperCase()}\n` +
    `12mo reported: ${w.fatalities} killed, ${w.events} events\n` +
    `Thru ${data.latest.data_through}. ${DISCLAIMER}`;
}

function lgaSummary(l) {
  const r = risk.riskFromFatalities(l.last12_fatalities);
  return `${l.lga}, ${l.state}\n` +
    `Risk: ${r.label.toUpperCase()}\n` +
    `12mo reported: ${l.last12_fatalities} killed, ${l.last12_events} events\n` +
    `Thru ${data.latest.data_through}. ${DISCLAIMER}`;
}

// --- flows -----------------------------------------------------------------

function flowCheckState(rest) {
  if (rest.length === 0) return zoneList("Check state - select zone:");
  const zone = pickZone(rest[0]);
  if (!zone) return end("Invalid zone. Dial again.");
  if (rest.length === 1) return stateList("Select state:", zone);
  const s = pickFromList(data.statesInZone(zone), rest[1]);
  if (!s) return end("Invalid state. Dial again.");
  return end(stateSummary(s));
}

function flowCheckLga(rest) {
  if (rest.length === 0) return zoneList("Check LGA - select zone:");
  const zone = pickZone(rest[0]);
  if (!zone) return end("Invalid zone. Dial again.");
  if (rest.length === 1) return stateList("Select state:", zone);
  const s = pickFromList(data.statesInZone(zone), rest[1]);
  if (!s) return end("Invalid state. Dial again.");
  return paginateLga(s, data.lgasInState(s.state), rest.slice(2));
}

// tail is the sequence of tokens after [zone, state]:
//   each leading "0" advances one page; the first non-"0" token is a selection.
function paginateLga(s, list, tail) {
  let page = 0;
  let sel = null;
  for (const t of tail) {
    if (t === "0") page += 1;
    else { sel = t; break; }
  }
  const maxPage = Math.max(0, Math.ceil(list.length / PAGE) - 1);
  if (page > maxPage) page = maxPage;

  if (sel !== null) {
    const item = list[page * PAGE + (parseInt(sel, 10) - 1)];
    return item ? end(lgaSummary(item)) : end("Invalid choice. Dial again.");
  }

  const start = page * PAGE;
  const items = list.slice(start, start + PAGE);
  const hasMore = start + PAGE < list.length;
  const lines = items.map((l, i) => `${i + 1}. ${l.lga}`).join("\n");
  return con(`${s.state} LGAs (pg ${page + 1}):\n${lines}${hasMore ? "\n0. More" : ""}`);
}

function flowNational() {
  const n = data.latest.national;
  const top = (data.latest.top_states_12mo || [])
    .slice(0, 3)
    .map((t) => `${t.state} ${t.fatalities}`)
    .join(", ");
  return end(
    `National (reported, thru ${data.latest.data_through})\n` +
    `12mo: ${n.last12_fatalities} killed, ${n.last12_events} events\n` +
    `Top: ${top}\n${DISCLAIMER}`
  );
}

function flowSubscribe(rest, phone) {
  if (rest.length === 0) return zoneList("Subscribe - select zone:");
  const zone = pickZone(rest[0]);
  if (!zone) return end("Invalid zone. Dial again.");
  if (rest.length === 1) return stateList("Subscribe - select state:", zone);
  const s = pickFromList(data.statesInZone(zone), rest[1]);
  if (!s) return end("Invalid state. Dial again.");
  if (rest.length === 2) return con(`Subscribe to ${s.state} alerts?\n1. Confirm\n2. Cancel`);
  if (rest[2] === "1") {
    store.subscribe(phone, s.state);
    return end(
      `Subscribed to ${s.state} alerts. Reply STOP via SMS to end. ` +
      `Info service; reported data; call 112 for emergencies.`
    );
  }
  return end("Subscription cancelled.");
}

function flowAbout() {
  return end(
    "NG Security Alerts: an information service, NOT emergency dispatch. " +
    `Figures are reported ACLED data (lower-bound), thru ${data.latest.data_through}. ` +
    "Emergencies: call 112."
  );
}

// --- entry point -----------------------------------------------------------

function handleUssd({ text = "", phoneNumber = "", sessionId = "" } = {}) {
  const parts = text === "" ? [] : String(text).split("*");
  if (parts.length === 0) return mainMenu();

  switch (parts[0]) {
    case "1": return flowCheckState(parts.slice(1));
    case "2": return flowCheckLga(parts.slice(1));
    case "3": return flowNational();
    case "4": return flowSubscribe(parts.slice(1), phoneNumber);
    case "5": return flowAbout();
    default:  return end("Invalid option. Dial again.");
  }
}

module.exports = { handleUssd, stateSummary, lgaSummary };
