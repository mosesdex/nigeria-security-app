#!/usr/bin/env python3
"""
Live news ingestion via GDELT DOC 2.0 API.

GDELT is fully open — no API key, no login. It monitors global news in real time.
We query Nigeria security terms, dedupe, tag by state mentioned in the headline,
and emit data/news.json for the dashboard's "Live signal" feed.

Docs: https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/
This is a *signal* layer (unverified reports), clearly labelled as such in the UI —
never presented as confirmed fact. That distinction is core to the product's safety model.
"""
import json, os, re, sys, time, urllib.parse, urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data")

STATES = ["Borno","Zamfara","Katsina","Sokoto","Kaduna","Kebbi","Niger","Benue",
          "Plateau","Yobe","Adamawa","Taraba","Nasarawa","Kogi","Kwara","Bauchi",
          "Gombe","Jigawa","Kano","Imo","Anambra","Enugu","Abia","Ebonyi","Rivers",
          "Delta","Bayelsa","Lagos","Ogun","Oyo","Ondo","Osun","Ekiti","Edo",
          "Cross River","Akwa Ibom","Abuja","Maiduguri"]

CITIES = ["Maiduguri","Abuja","Kano","Kaduna","Sokoto","Jos","Makurdi","Onitsha",
          "Aba","Owerri","Enugu","Zaria","Gusau","Birnin","Damaturu","Yola"]

# Security keywords a relevant headline must contain at least one of.
SEC_KW = re.compile(r"\b(kidnap|abduct|bandit|attack|killed|gunmen|gunman|boko|iswap|"
                    r"insurgen|herder|herdsmen|militant|terror|ambush|raid|massacre|"
                    r"hostage|ransom|separatist|ipob|sit-at-home|security|troops|army|"
                    r"soldiers|violence|clash|explosion|ied|slain|abduction)\b", re.I)

# Every query is already Nigeria-scoped, so GDELT pre-filters to Nigeria-relevant
# articles. We drop obvious off-topic noise (sports/entertainment that loosely
# matched "attack"/"killed" in the body) rather than requiring "Nigeria" in the title.
NOISE_RE = re.compile(r"\b(world cup|messi|ronaldo|football|soccer|premier league|"
                      r"la liga|striker|midfielder|goalkeeper|transfer window|"
                      r"box office|movie|film|album|grammy|celebrity|afcon|"
                      r"super eagles|match preview|kickoff|nba|tennis)\b", re.I)
# Per-state matcher (word-boundary), used for geo-tagging. \bNiger\b does NOT match
# "Nigeria" (trailing 'ia' blocks the boundary), fixing the earlier false positive.
STATE_RE = {s: re.compile(r"\b" + re.escape(s) + r"\b", re.I) for s in STATES}

QUERIES = [
    'Nigeria (kidnap OR abduct OR bandit OR ransom)',
    'Nigeria (attack OR killed OR gunmen OR massacre)',
    'Nigeria (Boko Haram OR ISWAP OR insurgent OR militant)',
    'Nigeria (herdsmen OR farmer OR communal) violence',
    'Nigeria (sit-at-home OR IPOB OR separatist)',
]


def fetch(query, timespan="3d", maxrecords=75, retries=2):
    params = urllib.parse.urlencode({
        "query": query, "mode": "artlist", "format": "json",
        "maxrecords": maxrecords, "timespan": timespan, "sort": "datedesc",
    })
    url = "https://api.gdeltproject.org/api/v2/doc/doc?" + params
    req = urllib.request.Request(url, headers={"User-Agent": "ng-security-platform/1.0 (open-data research)"})
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                body = r.read().decode("utf-8", "replace")
            return json.loads(body).get("articles", [])
        except Exception as e:
            wait = 4 * (attempt + 1)
            print(f"  ! {query[:40]} (try {attempt+1}): {e}", file=sys.stderr)
            if attempt < retries:
                time.sleep(wait)
    return []


def parse_date(s):
    # GDELT seendate format: 20260711T124500Z
    try:
        return datetime.strptime(s, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    except Exception:
        return None


def main():
    seen, out = set(), []
    dropped = 0
    for q in QUERIES:
        arts = fetch(q)
        print(f"  {q[:45]:47} -> {len(arts)}", file=sys.stderr)
        for a in arts:
            url = a.get("url", "")
            if not url or url in seen:
                continue
            seen.add(url)
            title = (a.get("title") or "").strip()
            if not title:
                continue
            # Relevance gate: security keyword present, obvious sports/entertainment out.
            if not SEC_KW.search(title) or NOISE_RE.search(title):
                dropped += 1
                continue
            dt = parse_date(a.get("seendate", ""))
            mentioned = [s for s in STATES if STATE_RE[s].search(title)]
            out.append({
                "title": title,
                "url": url,
                "domain": a.get("domain", ""),
                "language": a.get("language", ""),
                "date": dt.strftime("%Y-%m-%dT%H:%M:%SZ") if dt else None,
                "states": mentioned,
            })
        time.sleep(3)  # be polite to the free API — avoids 429s
    print(f"  (dropped {dropped} off-topic/noise headlines)", file=sys.stderr)

    # English-first, most-recent-first; keep a healthy but bounded set
    out.sort(key=lambda x: (x["language"] != "English", x["date"] or ""), reverse=False)
    out.sort(key=lambda x: x["date"] or "", reverse=True)
    out = out[:120]

    payload = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "GDELT DOC 2.0 (open, no auth) — unverified signal layer",
        "count": len(out),
        "articles": out,
    }
    json.dump(payload, open(os.path.join(OUT, "news.json"), "w"), indent=2)
    print(f"\nDONE. {len(out)} unique articles -> data/news.json", file=sys.stderr)


if __name__ == "__main__":
    main()
