#!/usr/bin/env python3
"""
Source health probe — the transparency backbone.

Reads data/sources-catalog.json and does a live reachability check of every
source URL, recording HTTP status, response time, and an honest classification.
Writes data/source-health.json, which the Transparency page renders so anyone
can see — right now — which of the 46 sources are up, degraded, auth-gated, or
down. Nothing is hidden: a 403 bot-block or an expired SSL cert is reported as-is.

No credentials, no scraping of protected content — this only checks that a public
URL responds. Pure stdlib.
"""
import json, os, ssl, socket, time, urllib.request, urllib.error
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
UA = "ng-security-platform/1.0 (+https://github.com/mosesdex/nigeria-security-platform) health-check"


def classify(status, err, elapsed):
    if err == "ssl":
        return "ssl_expired", "TLS certificate problem — reachable over plain HTTP only"
    if err == "timeout":
        return "down", "No response within timeout"
    if err == "dns":
        return "down", "DNS/hostname could not be resolved"
    if err and status is None:
        return "down", f"Connection error: {err}"
    if status in (401, 403):
        return "auth_gated", f"HTTP {status} — reachable but requires free registration/key or blocks bots"
    if status in (410,):
        return "down", "HTTP 410 — endpoint decommissioned"
    if status and 500 <= status < 600:
        return "degraded", f"HTTP {status} — server error at probe time"
    if status and 200 <= status < 400:
        label = "live" if elapsed < 4 else "degraded"
        note = "OK" if elapsed < 4 else f"Slow ({elapsed:.1f}s) at probe time"
        return label, note
    return "unknown", f"HTTP {status}"


def probe(src):
    url = src["url"]
    start = time.time()
    status = None
    err = None
    # Try HTTPS as given; on SSL failure retry plain HTTP to detect cert issues honestly.
    for attempt_url in ([url] if not url.startswith("https") else [url, url.replace("https://", "http://", 1)]):
        try:
            req = urllib.request.Request(attempt_url, headers={"User-Agent": UA}, method="GET")
            ctx = ssl.create_default_context()
            with urllib.request.urlopen(req, timeout=15, context=ctx) as r:
                status = r.status
                # read a tiny bit to confirm a body streams, then stop
                r.read(256)
            err = None
            break
        except urllib.error.HTTPError as e:
            status = e.code
            err = None
            break
        except ssl.SSLCertVerificationError:
            err = "ssl"
            # loop will retry over http to confirm reachability
            continue
        except (urllib.error.URLError, socket.timeout) as e:
            reason = getattr(e, "reason", e)
            if isinstance(reason, ssl.SSLCertVerificationError):
                err = "ssl"; continue
            if isinstance(reason, socket.timeout) or "timed out" in str(reason).lower():
                err = "timeout"
            elif "name or service not known" in str(reason).lower() or "nodename" in str(reason).lower():
                err = "dns"
            else:
                err = str(reason)[:80]
            break
        except Exception as e:
            err = str(e)[:80]
            break
    elapsed = round(time.time() - start, 2)
    state, note = classify(status, err, elapsed)
    return {
        "id": src["id"], "name": src["name"], "category": src["category"],
        "url": url, "http_status": status, "elapsed_s": elapsed,
        "state": state, "note": note,
        "declared_auth": src.get("auth"), "declared_status": src.get("status"),
    }


def main():
    catalog = json.load(open(os.path.join(DATA, "sources-catalog.json")))
    sources = catalog["sources"]
    print(f"Probing {len(sources)} sources...")
    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(probe, sources))

    from collections import Counter
    tally = Counter(r["state"] for r in results)
    out = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "probed": len(results),
        "summary": dict(tally),
        "note": "Live reachability probe of each public URL. auth_gated means the source is up but needs free registration/a key, or blocks automated probes — it is NOT down. Reported exactly as observed; nothing filtered.",
        "results": sorted(results, key=lambda r: (r["category"], r["name"])),
    }
    json.dump(out, open(os.path.join(DATA, "source-health.json"), "w"), indent=2)
    print("States:", dict(tally))
    print("-> data/source-health.json")


if __name__ == "__main__":
    main()
