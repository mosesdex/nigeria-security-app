#!/usr/bin/env python3
"""
Nigeria Security Platform — ACLED ingestion pipeline.

Reads the three ACLED "Nigeria - Conflict Events" workbooks published openly on
the Humanitarian Data Exchange (HDX) and aggregates them, by state (Admin1),
by LGA (Admin2) and by month, into compact JSON the dashboard/PWA consume.

Source: https://data.humdata.org/dataset/nigeria-acled-conflict-data  (ACLED, CC BY-NC 4.0)
No API key, no login, no scraping of protected endpoints — this is open data.

Every number produced here is a count of *reported* events/fatalities and is a
lower bound; rural violence is systematically under-reported (see report).
"""
import json, os, sys
from collections import defaultdict
from datetime import datetime, timezone

import openpyxl

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.environ.get("RAW_DIR", os.path.join(HERE, "..", "..", "..", "..", "scratchpad", "rawdata"))
OUT = os.path.join(HERE, "..", "data")
os.makedirs(OUT, exist_ok=True)

MONTHS = {m: i + 1 for i, m in enumerate(
    ["January","February","March","April","May","June",
     "July","August","September","October","November","December"])}

# ACLED Admin1 names -> geoBoundaries shapeName reconciliation (only where they differ)
STATE_ALIASES = {
    "Federal Capital Territory": "Abuja Federal Capital Territory",
    "Nassarawa": "Nasarawa",  # ACLED spells it with two s; geoBoundaries uses one
}

# The six geopolitical zones — used for regional roll-ups in the dashboard.
ZONES = {
    "North West": ["Jigawa","Kaduna","Kano","Katsina","Kebbi","Sokoto","Zamfara"],
    "North East": ["Adamawa","Bauchi","Borno","Gombe","Taraba","Yobe"],
    "North Central": ["Benue","Kogi","Kwara","Nassarawa","Niger","Plateau","Federal Capital Territory"],
    "South West": ["Ekiti","Lagos","Ogun","Ondo","Osun","Oyo"],
    "South East": ["Abia","Anambra","Ebonyi","Enugu","Imo"],
    "South South": ["Akwa Ibom","Bayelsa","Cross River","Delta","Edo","Rivers"],
}
STATE_TO_ZONE = {s: z for z, states in ZONES.items() for s in states}

FILES = {
    "political_violence": "acled_pv.xlsx",
    "civilian_targeting": "acled_civ.xlsx",
    "demonstrations": "acled_demo.xlsx",
}


def month_index(year, month_name):
    return int(year) * 12 + (MONTHS[month_name] - 1)


def read_workbook(path):
    """Yield (state, lga, pcode1, pcode2, year, month_name, events, fatalities)."""
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb["Data"]
    header = None
    for row in ws.iter_rows(values_only=True):
        if header is None:
            header = row
            idx = {name: i for i, name in enumerate(header)}
            continue
        if not row or row[idx["Country"]] != "Nigeria":
            continue
        fat_i = idx.get("Fatalities")  # demonstrations file has no Fatalities column
        yield (
            row[idx["Admin1"]],
            row[idx["Admin2"]],
            row[idx["Admin1 Pcode"]],
            row[idx["Admin2 Pcode"]],
            row[idx["Year"]],
            row[idx["Month"]],
            row[idx["Events"]] or 0,
            (row[fat_i] or 0) if fat_i is not None else 0,
        )
    wb.close()


def main():
    # Accumulators
    # national monthly: mi -> {cat: {events, fatalities}}
    nat = defaultdict(lambda: defaultdict(lambda: {"events": 0, "fatalities": 0}))
    # state: name -> {cat: {events, fatalities}} across windows computed later from monthly
    state_monthly = defaultdict(lambda: defaultdict(lambda: defaultdict(lambda: {"events": 0, "fatalities": 0})))
    lga_monthly = defaultdict(lambda: defaultdict(lambda: {"events": 0, "fatalities": 0}))
    lga_meta = {}
    state_pcode = {}

    max_mi = 0
    for cat, fname in FILES.items():
        path = os.path.join(RAW, fname)
        if not os.path.exists(path):
            print(f"!! missing {path}", file=sys.stderr); continue
        print(f"reading {fname} ...", file=sys.stderr)
        n = 0
        for state, lga, pc1, pc2, year, month, ev, fat in read_workbook(path):
            if state is None:
                continue
            mi = month_index(year, month)
            max_mi = max(max_mi, mi)
            nat[mi][cat]["events"] += ev
            nat[mi][cat]["fatalities"] += fat
            state_monthly[state][mi][cat]["events"] += ev
            state_monthly[state][mi][cat]["fatalities"] += fat
            state_pcode[state] = pc1
            key = (state, lga)
            lga_monthly[key][mi]["events"] += ev
            lga_monthly[key][mi]["fatalities"] += fat
            lga_meta[key] = pc2
            n += 1
        print(f"  {n} rows", file=sys.stderr)

    latest_year = max_mi // 12
    latest_month = max_mi % 12 + 1
    latest_label = f"{latest_year}-{latest_month:02d}"

    def window(mi, months):
        return mi > max_mi - months

    WINDOWS = {"last12": 12, "last24": 24, "last60": 60}

    # ---- national timeseries (since 2015 to keep it meaningful & compact) ----
    ts = []
    for mi in sorted(nat):
        if mi < 2015 * 12:
            continue
        y, m = mi // 12, mi % 12 + 1
        row = {"month": f"{y}-{m:02d}"}
        for cat in FILES:
            row[cat + "_events"] = nat[mi][cat]["events"]
            row[cat + "_fatalities"] = nat[mi][cat]["fatalities"]
        ts.append(row)

    # ---- per-state aggregates across windows ----
    states_out = []
    for state, months in state_monthly.items():
        entry = {
            "state": state,
            "geo_name": STATE_ALIASES.get(state, state),
            "zone": STATE_TO_ZONE.get(state, "Unknown"),
            "pcode": state_pcode.get(state),
            "windows": {},
        }
        for wname, wlen in WINDOWS.items():
            agg = defaultdict(lambda: {"events": 0, "fatalities": 0})
            for mi, cats in months.items():
                if window(mi, wlen):
                    for cat, v in cats.items():
                        agg[cat]["events"] += v["events"]
                        agg[cat]["fatalities"] += v["fatalities"]
            total_ev = sum(a["events"] for a in agg.values())
            total_fat = sum(a["fatalities"] for a in agg.values())
            entry["windows"][wname] = {
                "events": total_ev,
                "fatalities": total_fat,
                "by_category": {c: dict(agg[c]) for c in FILES if c in agg},
            }
        states_out.append(entry)
    states_out.sort(key=lambda e: e["windows"]["last12"]["fatalities"], reverse=True)

    # ---- per-LGA (last 12 & 24 months only, to bound size) ----
    lga_out = []
    for (state, lga), months in lga_monthly.items():
        rec = {"last12": {"events": 0, "fatalities": 0}, "last24": {"events": 0, "fatalities": 0}}
        for mi, v in months.items():
            if window(mi, 12):
                rec["last12"]["events"] += v["events"]; rec["last12"]["fatalities"] += v["fatalities"]
            if window(mi, 24):
                rec["last24"]["events"] += v["events"]; rec["last24"]["fatalities"] += v["fatalities"]
        if rec["last24"]["events"] == 0 and rec["last24"]["fatalities"] == 0:
            continue  # skip LGAs with no recent activity to keep file lean
        lga_out.append({
            "state": state, "lga": lga, "zone": STATE_TO_ZONE.get(state, "Unknown"),
            "pcode": lga_meta.get((state, lga)),
            "last12_events": rec["last12"]["events"], "last12_fatalities": rec["last12"]["fatalities"],
            "last24_events": rec["last24"]["events"], "last24_fatalities": rec["last24"]["fatalities"],
        })
    lga_out.sort(key=lambda e: e["last12_fatalities"], reverse=True)

    # ---- zone roll-up (last 12 months) ----
    zone_out = defaultdict(lambda: {"events": 0, "fatalities": 0, "states": 0})
    for s in states_out:
        z = zone_out[s["zone"]]
        z["events"] += s["windows"]["last12"]["events"]
        z["fatalities"] += s["windows"]["last12"]["fatalities"]
        z["states"] += 1

    # ---- national headline for latest snapshot ----
    def nat_window(months, cat=None):
        ev = fat = 0
        for mi, cats in nat.items():
            if window(mi, months):
                for c, v in cats.items():
                    if cat and c != cat:
                        continue
                    ev += v["events"]; fat += v["fatalities"]
        return ev, fat

    ev12, fat12 = nat_window(12)
    ev24, fat24 = nat_window(24)

    latest = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data_through": latest_label,
        "national": {
            "last12_events": ev12, "last12_fatalities": fat12,
            "last24_events": ev24, "last24_fatalities": fat24,
        },
        "top_states_12mo": [
            {"state": s["state"], "zone": s["zone"],
             "fatalities": s["windows"]["last12"]["fatalities"],
             "events": s["windows"]["last12"]["events"]}
            for s in states_out[:10]
        ],
        "zones_12mo": {z: v for z, v in sorted(zone_out.items(), key=lambda kv: -kv[1]["fatalities"])},
        "record_count": sum(1 for _ in ()) or (len(states_out), len(lga_out)),
    }

    json.dump(ts, open(os.path.join(OUT, "national_timeseries.json"), "w"))
    json.dump(states_out, open(os.path.join(OUT, "states.json"), "w"))
    json.dump(lga_out, open(os.path.join(OUT, "lga.json"), "w"))
    json.dump(latest, open(os.path.join(OUT, "latest.json"), "w"), indent=2)

    print(f"\nDONE. data through {latest_label}", file=sys.stderr)
    print(f"  national last-12mo: {ev12} events, {fat12} fatalities", file=sys.stderr)
    print(f"  states: {len(states_out)}  LGAs (active): {len(lga_out)}  timeseries points: {len(ts)}", file=sys.stderr)
    print(f"  top state (12mo fatalities): {states_out[0]['state']} = {states_out[0]['windows']['last12']['fatalities']}", file=sys.stderr)


if __name__ == "__main__":
    main()
