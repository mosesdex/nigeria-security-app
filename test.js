/** Smoke tests for the app: server boots, dashboard at root, data API, full
 *  report lifecycle, the ethnicity-rejection safety rule, and SMS mount. */
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { createServer } = require("./server");

function boot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ngapp-"));
  const app = createServer({
    storeFile: path.join(tmp, "store.json"),
    auditFile: path.join(tmp, "audit.json"),
    moderatorToken: "test-token",
  });
  return new Promise((res) => {
    const srv = app.listen(0, () => res({ srv, base: `http://localhost:${srv.address().port}` }));
  });
}

test("root serves the dashboard", async () => {
  const { srv, base } = await boot();
  try {
    const r = await fetch(base + "/");
    assert.equal(r.status, 200);
    assert.match(await r.text(), /Nigeria Security Dashboard/);
  } finally { srv.close(); }
});

test("data + status API", async () => {
  const { srv, base } = await boot();
  try {
    const states = await (await fetch(base + "/api/data/states")).json();
    assert.equal(states.length, 37);
    const s = await (await fetch(base + "/api/status")).json();
    assert.equal(s.ok, true);
    assert.ok(s.national.last12_fatalities > 0);
  } finally { srv.close(); }
});

test("report lifecycle: accepted, hidden, then verified appears", async () => {
  const { srv, base } = await boot();
  try {
    const p = await fetch(base + "/api/reports", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "Borno", incident_type: "kidnapping", severity: "danger" }) });
    assert.ok(p.status >= 200 && p.status < 300);
    const id = (await p.json()).id;
    let pub = await (await fetch(base + "/api/reports")).json();
    assert.ok(!pub.reports.find((r) => r.id === id));
    await fetch(base + "/api/moderation/" + id, { method: "POST",
      headers: { "Content-Type": "application/json", "X-Moderator-Token": "test-token" },
      body: JSON.stringify({ decision: "verify" }) });
    pub = await (await fetch(base + "/api/reports")).json();
    assert.ok(pub.reports.find((r) => r.id === id));
  } finally { srv.close(); }
});

test("SAFETY: ethnicity field rejected", async () => {
  const { srv, base } = await boot();
  try {
    const r = await fetch(base + "/api/reports", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "Kaduna", incident_type: "armed_attack", ethnicity: "x" }) });
    assert.equal(r.status, 400);
    assert.match(JSON.stringify((await r.json()).errors), /ethnicity/);
  } finally { srv.close(); }
});

test("SMS service mounted", async () => {
  const { srv, base } = await boot();
  try {
    const r = await fetch(base + "/sms-api/health");
    assert.equal(r.status, 200);
  } finally { srv.close(); }
});
