#!/usr/bin/env python3
"""
Orchestrator + provenance ledger.

Runs the connector framework and the source-health probe, then writes
data/ingestion-status.json — the single transparency artifact that records,
for every source: its ingestion mode, whether it ran, what it returned, and
when. The Transparency page renders this so the platform's data provenance is
inspectable by anyone, not asserted.
"""
import json, os
from datetime import datetime, timezone

import connectors
import health_check

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")


def main():
    print("== Running connectors ==")
    conn = connectors.run()
    for r in conn:
        print(f"  [{r['mode']:7}] {r['id']:16} {r['status']:16} {r.get('note','')[:64]}")

    print("\n== Probing source health ==")
    health_check.main()  # writes data/source-health.json
    health = json.load(open(os.path.join(DATA, "source-health.json")))

    catalog = json.load(open(os.path.join(DATA, "sources-catalog.json")))
    total = len(catalog["sources"])

    from collections import Counter
    modes = Counter(r["mode"] for r in conn)
    conn_status = Counter(r["status"] for r in conn)

    report = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "catalog_total": total,
        "ingestion": {
            "live_connectors": modes.get("live", 0),
            "adapters_ready": modes.get("adapter", 0),
            "manual_sources": modes.get("manual", 0),
            "live_ok": sum(1 for r in conn if r["mode"] == "live" and r["status"] == "ok"),
            "needs_credential": sum(1 for r in conn if r["status"] == "needs_credential"),
        },
        "connector_status_counts": dict(conn_status),
        "health_summary": health["summary"],
        "connectors": conn,
        "method": "Open connectors fetch live; credential-gated sources ship ready adapters that "
                  "activate on env vars; manual sources are reviewed by hand. Health = live URL probe. "
                  "No authentication, paywall, or access control is bypassed anywhere in this pipeline.",
    }
    json.dump(report, open(os.path.join(DATA, "ingestion-status.json"), "w"), indent=2)

    print("\n== Provenance ledger written: data/ingestion-status.json ==")
    print(f"   live connectors: {report['ingestion']['live_connectors']} "
          f"({report['ingestion']['live_ok']} returned data)")
    print(f"   adapters ready:  {report['ingestion']['adapters_ready']} "
          f"({report['ingestion']['needs_credential']} awaiting free credentials)")
    print(f"   manual sources:  {report['ingestion']['manual_sources']}")
    print(f"   health states:   {report['health_summary']}")


if __name__ == "__main__":
    main()
