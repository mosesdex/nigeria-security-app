/**
 * test.js — run with `node --test` (Node's built-in runner, no deps).
 *
 * Covers: risk bands & boundaries, USSD multi-step menu transitions, USSD
 * subscribe writing the store, the SMS keyword parser + handler, and the
 * subscription store round-trip. All state is written to TEMP files so nothing
 * touches a real subscriptions.json / outbox.json. No network is used.
 */

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Point the store + outbox at throwaway temp files BEFORE loading modules.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ng-sms-test-"));
process.env.SUBS_FILE = path.join(tmp, "subscriptions.json");
process.env.OUTBOX_FILE = path.join(tmp, "outbox.json");

const risk = require("./risk");
const store = require("./store");
const { handleUssd } = require("./ussd");
const { parseSms, handleSms } = require("./sms");

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

// --- risk model ------------------------------------------------------------
test("risk bands and boundaries", () => {
  assert.equal(risk.riskFromFatalities(0).label, "None");
  assert.equal(risk.riskFromFatalities(1).label, "Low");
  assert.equal(risk.riskFromFatalities(49).label, "Low");
  assert.equal(risk.riskFromFatalities(50).label, "Elevated");
  assert.equal(risk.riskFromFatalities(299).label, "Elevated");
  assert.equal(risk.riskFromFatalities(300).label, "High");
  assert.equal(risk.riskFromFatalities(999).label, "High");
  assert.equal(risk.riskFromFatalities(1000).label, "Severe");
  assert.equal(risk.riskFromFatalities(5883).level, 4); // Borno
  // junk / negatives clamp to None
  assert.equal(risk.riskFromFatalities("abc").label, "None");
  assert.equal(risk.riskFromFatalities(-5).label, "None");
});

// --- USSD transitions ------------------------------------------------------
test("USSD main menu on empty text", () => {
  const out = handleUssd({ text: "" });
  assert.ok(out.startsWith("CON "), "main menu is a CON screen");
  assert.match(out, /Check my state/);
  assert.match(out, /Subscribe to alerts/);
});

test("USSD check-my-state drills zone -> state -> summary", () => {
  // "1" = Check my state -> zone list
  let out = handleUssd({ text: "1" });
  assert.ok(out.startsWith("CON "));
  assert.match(out, /North East/);

  // "1*2" -> zone #2 (North East) -> its state list
  out = handleUssd({ text: "1*2" });
  assert.ok(out.startsWith("CON "));
  assert.match(out, /Borno/);

  // "1*2*3" -> state #3 in North East (Adamawa,Bauchi,Borno...) = Borno -> END summary
  out = handleUssd({ text: "1*2*3" });
  assert.ok(out.startsWith("END "));
  assert.match(out, /Borno/);
  assert.match(out, /SEVERE/);
  assert.match(out, /reported/i);
});

test("USSD invalid top-level option ends", () => {
  const out = handleUssd({ text: "9" });
  assert.ok(out.startsWith("END "));
  assert.match(out, /Invalid/);
});

test("USSD national summary", () => {
  const out = handleUssd({ text: "3" });
  assert.ok(out.startsWith("END "));
  assert.match(out, /National/);
  assert.match(out, /reported/i);
});

test("USSD LGA browse paginates and resolves a summary", () => {
  // 2 = Check an LGA, zone 2 (NE), state 3 (Borno) -> LGA page 1
  let out = handleUssd({ text: "2*2*3" });
  assert.ok(out.startsWith("CON "));
  assert.match(out, /LGAs \(pg 1\)/);
  assert.match(out, /0\. More/); // Borno has 27 LGAs, so more pages exist

  // append "0" to advance a page
  out = handleUssd({ text: "2*2*3*0" });
  assert.match(out, /pg 2/);

  // select item 1 on page 1 -> END LGA summary
  out = handleUssd({ text: "2*2*3*1" });
  assert.ok(out.startsWith("END "));
  assert.match(out, /Borno/);
});

test("USSD subscribe writes phone->state to the store", () => {
  const phone = "+2348000000001";
  // 4=subscribe, zone2=NE, state3=Borno, confirm=1
  const out = handleUssd({ text: "4*2*3*1", phoneNumber: phone });
  assert.ok(out.startsWith("END "));
  assert.match(out, /Subscribed to Borno/);
  assert.equal(store.load()[phone], "Borno");
  assert.ok(store.subscribersFor("Borno").includes(phone));
});

// --- SMS parser ------------------------------------------------------------
test("SMS keyword parser", () => {
  assert.deepEqual(parseSms("NG Borno"), { command: "NG", arg: "Borno" });
  assert.deepEqual(parseSms("sub zamfara"), { command: "SUB", arg: "zamfara" });
  assert.deepEqual(parseSms("STOP"), { command: "STOP", arg: "" });
  assert.deepEqual(parseSms("  ng   Cross River "), { command: "NG", arg: "Cross River" });
  assert.deepEqual(parseSms("   "), { command: "", arg: "" });
  assert.equal(parseSms("foobar").command, "FOOBAR");
});

// --- SMS handler -----------------------------------------------------------
test("SMS NG returns a risk summary", () => {
  const r = handleSms({ from: "+234800", text: "NG Borno" });
  assert.match(r.message, /Borno/);
  assert.match(r.message, /SEVERE/);
  assert.match(r.message, /112/); // safety line present
});

test("SMS NG with unknown state is handled", () => {
  const r = handleSms({ from: "+234800", text: "NG Atlantis" });
  assert.match(r.message, /not recognised/);
});

test("SMS SUB then STOP round-trips the store", () => {
  const phone = "+2348000000002";
  let r = handleSms({ from: phone, text: "SUB Zamfara" });
  assert.match(r.message, /Subscribed to Zamfara/);
  assert.equal(store.load()[phone], "Zamfara");

  r = handleSms({ from: phone, text: "STOP" });
  assert.match(r.message, /unsubscribed/);
  assert.equal(store.load()[phone], undefined);
});

test("SMS junk falls back to HELP-style guidance", () => {
  const r = handleSms({ from: "+234800", text: "hello there" });
  assert.match(r.message, /Unknown command/);
});

test("SMS HELP lists the commands", () => {
  const r = handleSms({ from: "+234800", text: "HELP" });
  assert.match(r.message, /NG <state>/);
  assert.match(r.message, /SUB <state>/);
  assert.match(r.message, /STOP/);
});

// --- store round-trip ------------------------------------------------------
test("store persists only phone->state and reads back", () => {
  store.subscribe("+2348000000003", "Kano");
  const raw = JSON.parse(fs.readFileSync(process.env.SUBS_FILE, "utf8"));
  assert.equal(raw["+2348000000003"], "Kano");
  // value is a bare string (state) — no nested object / extra PII fields
  assert.equal(typeof raw["+2348000000003"], "string");
});
