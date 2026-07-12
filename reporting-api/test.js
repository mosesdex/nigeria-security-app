/**
 * Phase 4 reporting-api tests. Run with:  node --test
 *
 * Each test group spins up an isolated app instance on an ephemeral port with a
 * throwaway store file, exercises it over real HTTP with the global fetch, then
 * tears down the server and deletes the temp files.
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const { createApp } = require("./server.js");

const MOD_TOKEN = "test-token";

function tempFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ng-report-test-"));
  return {
    dir,
    storeFile: path.join(dir, "store.json"),
    auditFile: path.join(dir, "audit.json"),
  };
}

function cleanup(t) {
  try {
    fs.rmSync(t.dir, { recursive: true, force: true });
  } catch (e) {
    /* ignore */
  }
}

// Boot an app + real HTTP server on an ephemeral port. Returns { base, close }.
async function boot(opts = {}) {
  const t = tempFiles();
  const app = createApp({
    storeFile: t.storeFile,
    auditFile: t.auditFile,
    moderatorToken: MOD_TOKEN,
    ...opts,
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((r) => server.close(r));
      cleanup(t);
    },
  };
}

const validReport = {
  state: "Kaduna",
  incident_type: "armed_attack",
  actor_category: "unknown_gunmen",
  severity: "danger",
  description: "Gunfire heard near the market, people fleeing.",
  channel: "app",
};

async function post(base, path_, body, headers = {}) {
  const res = await fetch(base + path_, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}
async function get(base, path_, headers = {}) {
  const res = await fetch(base + path_, { headers });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test("valid report is accepted, returns id + unverified, no PII echoed", async () => {
  const srv = await boot();
  try {
    const { status, json } = await post(srv.base, "/reports", {
      ...validReport,
      reporter_contact: "+2348012345678", // volunteered PII — must NOT come back
    });
    assert.strictEqual(status, 201);
    assert.ok(json.id, "should assign an id");
    assert.strictEqual(json.verification_status, "unverified");
    assert.strictEqual(json.state, "Kaduna");
    // No PII / contact / hint fields in the public view.
    assert.ok(!("reporter_contact" in json), "must not echo reporter_contact");
    assert.ok(!("corroboration_hint" in json), "must not expose hint publicly");
    assert.ok(!("channel" in json), "channel is minimised, not public");
    const raw = JSON.stringify(json);
    assert.ok(!raw.includes("2348012345678"), "phone number must never appear");
  } finally {
    await srv.close();
  }
});

test("report with ethnicity field is rejected 400 with policy error (KEY SAFETY TEST)", async () => {
  const srv = await boot();
  try {
    const { status, json } = await post(srv.base, "/reports", {
      ...validReport,
      ethnicity: "Fulani",
    });
    assert.strictEqual(status, 400);
    assert.strictEqual(json.ok, false);
    assert.ok(Array.isArray(json.errors));
    assert.ok(
      json.errors.some((e) => /ethnicity/.test(e) && /policy/.test(e)),
      "error must name the forbidden field and cite policy"
    );
  } finally {
    await srv.close();
  }
});

test("report with a name field is rejected 400 with policy error", async () => {
  const srv = await boot();
  try {
    const { status, json } = await post(srv.base, "/reports", {
      ...validReport,
      name: "John Doe",
      suspect_name: "Somebody",
    });
    assert.strictEqual(status, 400);
    assert.ok(json.errors.some((e) => /name/.test(e) && /policy/.test(e)));
  } finally {
    await srv.close();
  }
});

test("invalid state and invalid incident_type are rejected 400", async () => {
  const srv = await boot();
  try {
    const badState = await post(srv.base, "/reports", {
      ...validReport,
      state: "Wakanda",
    });
    assert.strictEqual(badState.status, 400);
    assert.ok(badState.json.errors.some((e) => /state/.test(e)));

    const badType = await post(srv.base, "/reports", {
      ...validReport,
      incident_type: "alien_invasion",
    });
    assert.strictEqual(badType.status, 400);
    assert.ok(badType.json.errors.some((e) => /incident_type/.test(e)));
  } finally {
    await srv.close();
  }
});

test("public feed hides unverified by default; verify makes it appear", async () => {
  const srv = await boot();
  try {
    // Use a low-signal state (no hotspot, single report) so it stays unverified.
    const created = await post(srv.base, "/reports", {
      ...validReport,
      state: "Ekiti",
    });
    const id = created.json.id;

    // Default feed excludes it.
    const feed1 = await get(srv.base, "/reports");
    assert.strictEqual(
      feed1.json.reports.find((r) => r.id === id),
      undefined,
      "unverified report must not be in the default feed"
    );

    // Transparency mode shows it, tagged.
    const feedU = await get(srv.base, "/reports?status=unverified");
    const u = feedU.json.reports.find((r) => r.id === id);
    assert.ok(u, "unverified report visible in transparency mode");
    assert.strictEqual(u.unverified, true);
    assert.ok(u.warning, "must carry a warning tag");

    // Moderator verifies it.
    const mod = await post(
      srv.base,
      `/moderation/${id}`,
      { decision: "verify", note: "confirmed against wire report" },
      { "X-Moderator-Token": MOD_TOKEN }
    );
    assert.strictEqual(mod.status, 200);
    assert.strictEqual(mod.json.verification_status, "verified");

    // Now it appears in the default public feed.
    const feed2 = await get(srv.base, "/reports");
    assert.ok(
      feed2.json.reports.find((r) => r.id === id),
      "verified report must appear in the default feed"
    );
  } finally {
    await srv.close();
  }
});

test("moderation endpoints require a valid X-Moderator-Token", async () => {
  const srv = await boot();
  try {
    const noAuth = await get(srv.base, "/moderation/queue");
    assert.strictEqual(noAuth.status, 401);

    const badAuth = await get(srv.base, "/moderation/queue", {
      "X-Moderator-Token": "wrong",
    });
    assert.strictEqual(badAuth.status, 401);

    const ok = await get(srv.base, "/moderation/queue", {
      "X-Moderator-Token": MOD_TOKEN,
    });
    assert.strictEqual(ok.status, 200);
    assert.ok(Array.isArray(ok.json.queue));
  } finally {
    await srv.close();
  }
});

test("rate limiting kicks in after capacity is exhausted", async () => {
  // Tiny bucket, no refill within the test window.
  const srv = await boot({ rateLimitCapacity: 3, rateLimitRefillPerSec: 0.0001 });
  try {
    const codes = [];
    for (let i = 0; i < 6; i++) {
      const r = await post(srv.base, "/reports", { ...validReport, state: "Lagos" });
      codes.push(r.status);
    }
    const accepted = codes.filter((c) => c === 201).length;
    const limited = codes.filter((c) => c === 429).length;
    assert.strictEqual(accepted, 3, "exactly capacity requests accepted");
    assert.ok(limited >= 1, "further requests are rate-limited (429)");
  } finally {
    await srv.close();
  }
});

test("corroboration hint fires on 2+ matching reports and is moderator-only", async () => {
  const srv = await boot();
  try {
    // First report of this state+type: no multi-report corroboration yet.
    await post(srv.base, "/reports", { ...validReport, state: "Ekiti", incident_type: "kidnapping" });
    // Second matching report → should raise the corroboration hint.
    const second = await post(srv.base, "/reports", {
      ...validReport,
      state: "Ekiti",
      incident_type: "kidnapping",
    });
    // Public view never exposes the hint.
    assert.ok(!("corroboration_hint" in second.json));

    // The moderator queue does expose it.
    const q = await get(srv.base, "/moderation/queue", {
      "X-Moderator-Token": MOD_TOKEN,
    });
    const withHint = q.json.queue.filter(
      (r) => r.corroboration_hint && r.corroboration_hint.corroborated_signal
    );
    assert.ok(
      withHint.length >= 1,
      "at least one queued report carries a corroboration hint"
    );
    assert.ok(
      withHint.some((r) =>
        r.corroboration_hint.reasons.some((x) => /independent/.test(x))
      ),
      "hint reason cites independent matching reports"
    );
  } finally {
    await srv.close();
  }
});

test("hotspot state raises a corroboration hint on a single report", async () => {
  const srv = await boot();
  try {
    // Borno is a known high-fatality hotspot in states.json.
    await post(srv.base, "/reports", { ...validReport, state: "Borno" });
    const q = await get(srv.base, "/moderation/queue", {
      "X-Moderator-Token": MOD_TOKEN,
    });
    const borno = q.json.queue.find((r) => r.state === "Borno");
    assert.ok(borno, "borno report queued");
    assert.ok(
      borno.corroboration_hint &&
        borno.corroboration_hint.reasons.some((x) => /hotspot/.test(x)),
      "single-report hotspot hint fires"
    );
  } finally {
    await srv.close();
  }
});

test("/health and /stats report sane shapes", async () => {
  const srv = await boot();
  try {
    await post(srv.base, "/reports", { ...validReport, state: "Kano" });
    const h = await get(srv.base, "/health");
    assert.strictEqual(h.json.status, "ok");
    assert.strictEqual(typeof h.json.reports, "number");
    assert.strictEqual(typeof h.json.pending, "number");

    const s = await get(srv.base, "/stats");
    assert.strictEqual(typeof s.json.total, "number");
    assert.ok(s.json.by_status && s.json.by_state && s.json.by_incident_type);
    assert.strictEqual(s.json.by_state.Kano, 1);
  } finally {
    await srv.close();
  }
});
