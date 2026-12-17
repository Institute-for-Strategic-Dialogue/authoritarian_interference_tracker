"""AIT Public Frontend — fetches from Incident Manager API, serves visualizations."""

import os
import random
import re
import time
from collections import Counter, defaultdict
from datetime import datetime, date
from io import BytesIO, StringIO

import httpx
import pandas as pd
from flask import (
    Flask, Response, abort, jsonify, redirect, render_template, request,
    send_file, session, url_for,
)

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", "dev-secret-change-me")

IM_URL = os.environ.get("INCIDENT_MANAGER_URL", "http://localhost:6003")
REVIEW_UI_URL = os.environ.get("REVIEW_UI_URL", "http://localhost:6004")

# Persistent HTTP client — reuses connections instead of leaking them
_http_client = httpx.Client(timeout=30.0, limits=httpx.Limits(max_connections=10, max_keepalive_connections=5))

# ---------------------------------------------------------------------------
# Mappings
# ---------------------------------------------------------------------------

TOOL_DISPLAY = {
    "cyber_operations": "Cyber Operations",
    "kinetic_operations": "Kinetic Operations",
    "information_manipulation": "Information Operations",
    "malign_finance": "Malign Finance",
    "civil_society_subversion": "Political and Civil Society Subversion",
}

ACTOR_DISPLAY = {
    "russia": "Russia", "china": "China", "iran": "Iran",
    "north_korea": "North Korea", "belarus": "Belarus",
}

COUNTRY_NAMES = {
    # Multilateral targets — an operation against the organization as an
    # institution rather than a single member state. EU and NATO have their
    # own codes; MULTILATERAL covers the rest (UN, OSCE, G7, ...).
    "EU": "European Union",
    "NATO": "NATO",
    "MULTILATERAL": "Other Multilateral Organizations",
    "AL": "Albania", "AT": "Austria", "AU": "Australia", "BA": "Bosnia and Herzegovina",
    "BE": "Belgium", "BG": "Bulgaria", "BY": "Belarus", "CA": "Canada",
    "CH": "Switzerland", "CY": "Cyprus", "CZ": "Czechia", "DE": "Germany",
    "DK": "Denmark", "EE": "Estonia", "ES": "Spain", "FI": "Finland",
    "FR": "France", "GB": "United Kingdom", "GE": "Georgia", "GR": "Greece",
    "HR": "Croatia", "HU": "Hungary", "IE": "Ireland", "IS": "Iceland",
    "IT": "Italy", "LT": "Lithuania", "LU": "Luxembourg", "LV": "Latvia",
    "MD": "Moldova", "ME": "Montenegro", "MK": "North Macedonia", "MT": "Malta",
    "NL": "Netherlands", "NO": "Norway", "NZ": "New Zealand", "PL": "Poland",
    "PT": "Portugal", "RO": "Romania", "RS": "Serbia", "SE": "Sweden",
    "SI": "Slovenia", "SK": "Slovakia", "TR": "Turkey", "UA": "Ukraine",
    "US": "United States", "XK": "Kosovo",
    "AE": "United Arab Emirates", "AF": "Afghanistan", "AM": "Armenia",
    "AZ": "Azerbaijan", "BR": "Brazil", "CN": "China", "EG": "Egypt",
    "ID": "Indonesia", "IQ": "Iraq", "IR": "Iran", "JP": "Japan",
    "KP": "North Korea", "KR": "South Korea", "KZ": "Kazakhstan",
    "MX": "Mexico", "PK": "Pakistan", "RU": "Russia", "SA": "Saudi Arabia",
    "SG": "Singapore", "SY": "Syria", "TW": "Taiwan", "UZ": "Uzbekistan",
    "VN": "Vietnam", "ZA": "South Africa",
}

# TTP → display parent type (for treemap grouping).
# Keys MUST match the canonical TTP strings emitted by extraction.
# The full vocab lives in ait_generation/incident-manager taxonomy + prompts;
# any TTP missing here falls back to "Other" in the treemap.
_TTP_PARENT = {
    # Information Operations
    "inauthentic news websites": "Information Operations",
    "false narrative": "Information Operations",
    "inauthentic accounts": "Information Operations",
    "algorithm manipulation": "Information Operations",
    "content fabrication": "Information Operations",
    "artificial intelligence": "Information Operations",
    "censorship": "Information Operations",
    "trusted source co-option": "Information Operations",
    "narrative laundering": "Information Operations",
    # Cyber Operations
    "DDoS attack": "Cyber Operations",
    "ransomware": "Cyber Operations",
    "defacement or destruction": "Cyber Operations",
    "infrastructure intrusion": "Cyber Operations",
    "malware": "Cyber Operations",
    "social engineering": "Cyber Operations",
    "account hijacking": "Cyber Operations",
    "supply chain attacks": "Cyber Operations",
    "data theft": "Cyber Operations",
    "hack-and-leak": "Cyber Operations",
    # Kinetic Operations
    "surveillance": "Kinetic Operations",
    "vandalism": "Kinetic Operations",
    "sabotage": "Kinetic Operations",
    "physical threats or harassment": "Kinetic Operations",
    "drone incursion or airspace violation": "Kinetic Operations",
    "targeted assassination": "Kinetic Operations",
    "weaponized migration": "Kinetic Operations",
    "critical infrastructure attack": "Kinetic Operations",
    "agent recruitment": "Kinetic Operations",
    # Political and Civil Society Subversion
    "political party infiltration": "Political and Civil Society Subversion",
    "protest mobilization": "Political and Civil Society Subversion",
    "vote-buying": "Political and Civil Society Subversion",
    "foreign funding of parties or candidates": "Political and Civil Society Subversion",
    "unregistered foreign agent": "Political and Civil Society Subversion",
    "front organization or government-organized NGO": "Political and Civil Society Subversion",
    "think-tank or academic institute capture": "Political and Civil Society Subversion",
    "voter suppression": "Political and Civil Society Subversion",
    "transnational repression": "Political and Civil Society Subversion",
    # Malign Finance
    "bribery": "Malign Finance",
    "money laundering": "Malign Finance",
    "fraud": "Malign Finance",
    "shell company": "Malign Finance",
    "sanctions evasion": "Malign Finance",
}

COUNTRY_CENTROIDS = {
    "Albania": {"lat": 41.15, "lon": 20.17}, "Austria": {"lat": 47.52, "lon": 14.55},
    "Australia": {"lat": -25.27, "lon": 133.78}, "Bosnia and Herzegovina": {"lat": 43.92, "lon": 17.68},
    "Belgium": {"lat": 50.50, "lon": 4.47}, "Bulgaria": {"lat": 42.73, "lon": 25.49},
    "Belarus": {"lat": 53.71, "lon": 27.95}, "Canada": {"lat": 56.13, "lon": -106.35},
    "Switzerland": {"lat": 46.82, "lon": 8.23}, "Cyprus": {"lat": 35.13, "lon": 33.43},
    "Czechia": {"lat": 49.82, "lon": 15.47}, "Germany": {"lat": 51.17, "lon": 10.45},
    "Denmark": {"lat": 56.26, "lon": 9.50}, "Estonia": {"lat": 58.60, "lon": 25.01},
    "Spain": {"lat": 40.46, "lon": -3.75}, "Finland": {"lat": 61.92, "lon": 25.75},
    "France": {"lat": 46.23, "lon": 2.21}, "United Kingdom": {"lat": 55.38, "lon": -3.44},
    "Georgia": {"lat": 42.32, "lon": 43.36}, "Greece": {"lat": 39.07, "lon": 21.82},
    "Croatia": {"lat": 45.10, "lon": 15.20}, "Hungary": {"lat": 47.16, "lon": 19.50},
    "Ireland": {"lat": 53.14, "lon": -7.69}, "Iceland": {"lat": 64.96, "lon": -19.02},
    "Italy": {"lat": 41.87, "lon": 12.57}, "Lithuania": {"lat": 55.17, "lon": 23.88},
    "Luxembourg": {"lat": 49.82, "lon": 6.13}, "Latvia": {"lat": 56.88, "lon": 24.60},
    "Moldova": {"lat": 47.41, "lon": 28.37}, "Montenegro": {"lat": 42.71, "lon": 19.37},
    "North Macedonia": {"lat": 41.51, "lon": 21.75}, "Malta": {"lat": 35.94, "lon": 14.38},
    "Netherlands": {"lat": 52.13, "lon": 5.29}, "Norway": {"lat": 60.47, "lon": 8.47},
    "New Zealand": {"lat": -40.90, "lon": 174.89}, "Poland": {"lat": 51.92, "lon": 19.15},
    "Portugal": {"lat": 39.40, "lon": -8.22}, "Romania": {"lat": 45.94, "lon": 24.97},
    "Serbia": {"lat": 44.02, "lon": 21.01}, "Sweden": {"lat": 60.13, "lon": 18.64},
    "Slovenia": {"lat": 46.15, "lon": 14.99}, "Slovakia": {"lat": 48.67, "lon": 19.70},
    "Turkey": {"lat": 38.96, "lon": 35.24}, "Ukraine": {"lat": 48.38, "lon": 31.17},
    "United States": {"lat": 37.09, "lon": -95.71}, "Kosovo": {"lat": 42.60, "lon": 20.90},
    "Armenia": {"lat": 40.07, "lon": 45.04},
    "Azerbaijan": {"lat": 40.14, "lon": 47.58},
    "Liechtenstein": {"lat": 47.17, "lon": 9.55},
    "Andorra": {"lat": 42.55, "lon": 1.60},
    "Monaco": {"lat": 43.74, "lon": 7.42},
    "San Marino": {"lat": 43.94, "lon": 12.46},
}

REGION_GROUPS = {
    "EU": ["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE",
           "IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE"],
    "NATO": ["AL","BE","BG","CA","HR","CZ","DK","EE","FR","DE","GR","HU","IS","IT",
             "LV","LT","LU","ME","NL","MK","NO","PL","PT","RO","SK","SI","ES","TR",
             "GB","US"],
    "OSCE": ["AL","AT","BA","BE","BG","CA","CH","CY","CZ","DE","DK","EE","ES","FI",
             "FR","GB","GE","GR","HR","HU","IE","IS","IT","LT","LU","LV","MD","ME",
             "MK","MT","NL","NO","NZ","PL","PT","RO","RS","SE","SI","SK","TR","UA","US"],
    "Five Eyes": ["AU","CA","GB","NZ","US"],
    "Europe": ["AL","AT","BA","BE","BG","BY","CH","CY","CZ","DE","DK","EE","ES","FI",
               "FR","GB","GE","GR","HR","HU","IE","IS","IT","LT","LU","LV","MD","ME",
               "MK","MT","NL","NO","PL","PT","RO","RS","SE","SI","SK","TR","UA","XK"],
    "North America": ["US","CA"],
}

# ---------------------------------------------------------------------------
# Caches (avoid hitting IM API on every request)
# ---------------------------------------------------------------------------

# Stats cache — context processor hits this on every page load
_stats_cache = {"data": None, "ts": 0}
STATS_CACHE_TTL = 120  # seconds


def _fetch_stats() -> dict:
    """Cached stats fetch for the context processor."""
    now = time.time()
    if _stats_cache["data"] is not None and (now - _stats_cache["ts"]) < STATS_CACHE_TTL:
        return _stats_cache["data"]
    try:
        resp = _http_client.get(f"{IM_URL}/incidents/stats")
        resp.raise_for_status()
        _stats_cache["data"] = resp.json()
        _stats_cache["ts"] = now
    except Exception:
        pass
    return _stats_cache["data"] or {}


# Incident data cache

_cache = {"data": None, "ts": 0}
CACHE_TTL = 60  # seconds


def _fetch_all_incidents() -> list[dict]:
    """Fetch all approved non-hidden incidents from Incident Manager, with caching."""
    now = time.time()
    if _cache["data"] is not None and (now - _cache["ts"]) < CACHE_TTL:
        return _cache["data"]

    try:
        resp = _http_client.get(
            f"{IM_URL}/incidents/export",
            params={"status": "approved"},
        )
        resp.raise_for_status()
        raw = resp.json()
    except Exception as e:
        app.logger.error(f"Failed to fetch incidents: {e}")
        return _cache["data"] or []

    incidents = []
    last_updated = None
    for inc in raw:
        if inc.get("hidden"):
            continue
        upd = inc.get("updated_at")
        if upd and (last_updated is None or upd > last_updated):
            last_updated = upd
        incidents.append(_transform(inc))

    # Sort reverse chronological by end_year, with start_year as the
    # tiebreak. Ongoing incidents (end_year is None) sort to the very top
    # — they're still happening, so "most recent" applies. A 2021-2025
    # campaign sorts alongside other 2025-ending incidents rather than
    # being buried in the 2021 bucket.
    incidents.sort(
        key=lambda x: (
            x.get("end_year") if x.get("end_year") is not None else 9999,
            x.get("start_year") or 0,
        ),
        reverse=True,
    )

    _cache["data"] = incidents
    _cache["ts"] = now
    _cache["last_updated"] = last_updated
    return incidents


# Broad target categories. Keys come from the incident-manager
# (src/target_types.py); order here is display order.
TARGET_TYPES = [
    ("elections", "Elections and electoral bodies"),
    ("government", "Government institutions and officials"),
    ("military_defense", "Military and defense industry"),
    ("critical_infrastructure", "Critical infrastructure"),
    ("media", "Media and journalists"),
    ("politicians_activists", "Politicians, activists and other critics"),
    ("communities", "Ethnic, religious and other communities"),
    ("diaspora_dissidents", "Diaspora and dissidents"),
    ("private_sector", "Businesses and private-sector organizations"),
]
TARGET_DISPLAY = dict(TARGET_TYPES)


def _transform(inc: dict) -> dict:
    """Transform an Incident Manager API response into frontend format."""
    actors = [ACTOR_DISPLAY.get(a, a.title()) for a in (inc.get("threat_actors") or [])]
    countries = [COUNTRY_NAMES.get(c, c) for c in (inc.get("target_countries") or [])]
    tools = [TOOL_DISPLAY.get(t, t.replace("_", " ").title()) for t in (inc.get("incident_types") or [])]

    start_date = inc.get("start_date")
    end_date = inc.get("end_date")
    start_year = int(start_date[:4]) if start_date else None
    end_year = int(end_date[:4]) if end_date else None

    return {
        "id": inc.get("id"),
        "title": inc.get("title", ""),
        "summary": inc.get("summary", ""),
        "slug": _slugify(inc.get("title", "")),
        "actors": actors,
        "countries": countries,
        "country_codes": inc.get("target_countries") or [],
        "tools": tools,
        "start_year": start_year,
        "end_year": end_year,
        "date_display": _date_display(start_year, end_year),
        "source_urls": inc.get("source_urls") or [],
        "source_count": inc.get("source_count", 0),
        "confidence_score": inc.get("confidence_score"),
        "campaign_name": inc.get("campaign_name"),
        "attribution_basis": inc.get("attribution_basis"),
        "review_status": inc.get("review_status"),
        "source": inc.get("source"),
        "ttps": inc.get("ttps") or [],
        "targets": [TARGET_DISPLAY.get(t, t.replace("_", " ").capitalize()) for t in (inc.get("target_types") or [])],
        # Drop soft-removed entities at the source so they never reach any
        # public visualization (chord, table, network) or related-incident
        # matching.
        "entities": [e for e in (inc.get("entities") or []) if not e.get("hidden")],
    }


def _date_display(start_year, end_year):
    if start_year and end_year:
        return f"{start_year} — {end_year}" if start_year != end_year else str(start_year)
    if start_year:
        return f"{start_year} — ongoing"
    return "Unknown"


def _slugify(s):
    import re
    s = s.lower().strip()
    s = re.sub(r"[^\w\s-]", "", s)
    s = re.sub(r"[\s_-]+", "-", s)
    return s.strip("-")[:80]


def _year_range(start_year, end_year):
    """Return list of years an incident spans (for volume-over-time)."""
    current_year = datetime.now().year
    s = start_year or current_year
    e = end_year or current_year
    return list(range(s, e + 1))


# Regexes for the EU / NATO multilateral classification. EU keywords win
# when an incident matches both — the body's precedence is EU > NATO > Other.
_MULTI_EU_RE = re.compile(
    r"\b(EU|European Union|European Parliament|European Commission|"
    r"European Council|Europol|EEAS)\b",
    re.IGNORECASE,
)
_MULTI_NATO_RE = re.compile(r"\b(NATO|Atlantic Alliance|Allied Command)\b", re.IGNORECASE)


MULTILATERAL_CODES = {"EU", "NATO", "MULTILATERAL"}


def _multilateral_group(inc) -> str | None:
    """Return 'EU', 'NATO', or 'Other' for an incident targeting a
    multilateral organization, None otherwise. Precedence EU > NATO > Other
    so each incident lands in one bucket.

    Incidents carry explicit EU / NATO codes since the code split. Older ones
    tagged only MULTILATERAL (not yet re-tagged) fall back to a keyword scan.
    """
    codes = set(inc.get("country_codes") or [])
    if "EU" in codes:
        return "EU"
    if "NATO" in codes:
        return "NATO"
    if "MULTILATERAL" not in codes:
        return None
    text = f"{inc.get('title') or ''}  {inc.get('summary') or ''}"
    if _MULTI_EU_RE.search(text):
        return "EU"
    if _MULTI_NATO_RE.search(text):
        return "NATO"
    return "Other"


def _parse_search_query(q: str):
    """Parse a Google-style search string into AND/OR/NOT groups.

    Mirrors what Postgres `websearch_to_tsquery` does on the backend so the
    public frontend (which filters a cached snapshot in Python) gives the
    same answers as the editorial backend. Supports:
      - bare words (AND'd together within a group)
      - "exact phrases" (matched as substrings, AND'd)
      - OR (case-insensitive) to split into alternative groups
      - -term and -"phrase" to exclude

    Returns a list of {"include": [...], "phrases": [...], "exclude": [...]}.
    A row matches if ANY group matches.
    """
    import shlex
    try:
        tokens = shlex.split(q, posix=True)
    except ValueError:
        # Unterminated quote — fall back to a single literal token.
        tokens = [q]

    groups = []
    cur = {"include": [], "phrases": [], "exclude": []}
    for raw in tokens:
        if raw.upper() == "OR":
            groups.append(cur)
            cur = {"include": [], "phrases": [], "exclude": []}
            continue
        negate = raw.startswith("-") and len(raw) > 1
        tok = raw[1:] if negate else raw
        bucket = "exclude" if negate else ("phrases" if " " in tok else "include")
        cur[bucket].append(tok.lower())
    groups.append(cur)
    # Drop empty groups so a trailing OR doesn't widen the match to everything.
    return [g for g in groups if g["include"] or g["phrases"] or g["exclude"]]


def _matches_search(hay: str, groups) -> bool:
    """True when at least one group matches the lowercased haystack."""
    if not groups:
        return True
    for g in groups:
        if all(t in hay for t in g["include"]) \
                and all(p in hay for p in g["phrases"]) \
                and not any(t in hay for t in g["exclude"]):
            return True
    return False


def _filter_incidents(incidents, filters):
    search_groups = _parse_search_query(filters["q"]) if filters.get("q") else None
    out = []
    for inc in incidents:
        if search_groups:
            entity_names = " ".join(e.get("name", "") for e in (inc.get("entities") or []))
            hay = f"{inc['title']} {inc['summary']} {entity_names}".lower()
            if not _matches_search(hay, search_groups):
                continue
        if filters.get("entities"):
            inc_entity_names = {e.get("normalized_name", e.get("name", "")).lower() for e in (inc.get("entities") or [])}
            if not any(en.lower() in inc_entity_names for en in filters["entities"]):
                continue
        if filters.get("ttp"):
            if filters["ttp"].lower() not in [t.lower() for t in (inc.get("ttps") or [])]:
                continue
        if filters.get("actors"):
            if not set(inc["actors"]).intersection(filters["actors"]):
                continue
        if filters.get("countries"):
            if not set(inc["countries"]).intersection(filters["countries"]):
                continue
        if filters.get("tools"):
            if not set(inc["tools"]).intersection(filters["tools"]):
                continue
        if filters.get("targets"):
            if not set(inc.get("targets") or []).intersection(filters["targets"]):
                continue
        # Date filter uses window-overlap semantics: include an incident
        # whenever its [start_year, end_year] window overlaps with the
        # filter window at all. So a 2013-2015 incident matches a
        # 2014-2016 filter (it was active in 2014 and 2015), and an
        # ongoing 2010- incident matches every filter window from 2010
        # onward. Ongoing incidents (end_year is None) are treated as
        # extending forever — they pass the start-bound check by default.
        if filters.get("start"):
            eff_end = inc.get("end_year")
            if eff_end is not None and eff_end < filters["start"]:
                continue  # incident ended before window opens
        if filters.get("end"):
            if (inc["start_year"] or 9999) > filters["end"]:
                continue  # incident hadn't started by the time window closes
        if filters.get("region"):
            region_codes = set(REGION_GROUPS.get(filters["region"], []))
            if not set(inc.get("country_codes", [])).intersection(region_codes):
                continue
        if filters.get("mgroup"):
            # mgroup restricts to multilateral-target incidents in one of
            # EU/NATO/Other; incidents with no multilateral code are excluded.
            if _multilateral_group(inc) != filters["mgroup"]:
                continue
        out.append(inc)
    return out


def _collect_meta(incidents):
    actors, countries, tools, years = Counter(), Counter(), Counter(), Counter()
    targets = Counter()
    for inc in incidents:
        for t in inc.get("targets") or []: targets[t] += 1
        for a in inc["actors"]: actors[a] += 1
        for c in inc["countries"]: countries[c] += 1
        for t in inc["tools"]: tools[t] += 1
        if inc["start_year"]: years[inc["start_year"]] += 1
    return {
        "actors": sorted(actors.items(), key=lambda x: (-x[1], x[0])),
        "countries": sorted(countries.items(), key=lambda x: (-x[1], x[0])),
        "tools": sorted(tools.items(), key=lambda x: (-x[1], x[0])),
        "years": sorted(years.items()),
        "regions": list(REGION_GROUPS.keys()),
        # Fixed order; counts from the current catalog.
        "targets": [[label, targets[label]] for _, label in TARGET_TYPES],
    }


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    is_admin = session.get("admin", False)
    return render_template("index.html", is_admin=is_admin)


@app.route("/api/config")
def api_config():
    return jsonify({
        "colors": {
            "primary": "#C7074D",
            "accent_orange": "#E76863", "accent_yellow": "#D4A843",
            "accent_green": "#3A8A6E", "accent_teal": "#2B7A6B",
            "accent_lightblue": "#5B9FCC", "accent_blue": "#0068B2",
            "accent_purple": "#4C4193", "accent_pink": "#D4587A",
            "ta_russia": "#0068B2", "ta_china": "#C7074D",
        },
        "actor_palette": {
            "Russia": "#0068B2", "China": "#C7074D",
            "Iran": "#3A8A6E", "North Korea": "#D4A843",
            "Belarus": "#5C6771", "Other": "#B4B2B1", "Unknown": "#B4B2B1",
        },
    })


@app.route("/api/meta")
def api_meta():
    incidents = _fetch_all_incidents()
    return jsonify(_collect_meta(incidents))


@app.route("/api/incidents")
def api_incidents():
    start_raw = request.args.get("start")
    end_raw = request.args.get("end")

    def parse_multi(name):
        v = request.args.get(name, "").strip()
        return [s.strip() for s in v.split(",") if s.strip()] if v else []

    filters = {
        "start": int(start_raw) if start_raw else None,
        "end": int(end_raw) if end_raw else None,
        "actors": parse_multi("actors"),
        "countries": parse_multi("countries"),
        "tools": parse_multi("tools"),
        "targets": parse_multi("targets"),
        "entities": parse_multi("entities"),
        "ttp": request.args.get("ttp", "").strip() or None,
        "q": request.args.get("q", "").strip() or None,
        "region": request.args.get("region", "").strip() or None,
        "mgroup": request.args.get("mgroup", "").strip() or None,
    }

    page = max(1, int(request.args.get("page", 1)))
    page_size = min(100, int(request.args.get("page_size", 25)))

    all_incidents = _fetch_all_incidents()
    filtered = _filter_incidents(all_incidents, filters)

    # --- Volume over time (replaces heatmap) ---
    vol = defaultdict(lambda: defaultdict(int))
    for inc in filtered:
        years = _year_range(inc["start_year"], inc["end_year"])
        for y in years:
            for a in (inc["actors"] or ["Unknown"]):
                vol[y][a] += 1
    volume_rows = [{"year": y, "actor": a, "count": c}
                   for y, bucket in sorted(vol.items()) for a, c in bucket.items()]

    # --- Stacked bar: tools x actor ---
    tba = defaultdict(lambda: defaultdict(int))
    for inc in filtered:
        for t in (inc["tools"] or ["Unspecified"]):
            for a in (inc["actors"] or ["Unknown"]):
                tba[t][a] += 1
    stacked_rows = [{"tool": t, "actor": a, "count": c}
                    for t, bucket in tba.items() for a, c in bucket.items()]

    # --- Target type x actor (each incident counted once per pair) ---
    txa = defaultdict(lambda: defaultdict(int))
    for inc in filtered:
        for t in set(inc.get("targets") or []):
            for a in set(inc["actors"] or ["Unknown"]):
                txa[t][a] += 1
    target_rows = [{"target": t, "actor": a, "count": c}
                   for t, bucket in txa.items() for a, c in bucket.items()]
    # Incidents with no target type yet (before the backfill, or not
    # classifiable), so the matrix can say how many it isn't showing.
    unclassified_targets = defaultdict(int)
    for inc in filtered:
        if not inc.get("targets"):
            for a in set(inc["actors"] or ["Unknown"]):
                unclassified_targets[a] += 1

    # Named targets behind each actor x target-type cell: entities tagged
    # with the target role in those incidents. Entities aren't tied to a
    # single target type, so this is "named targets in these incidents".
    cell_names = defaultdict(lambda: defaultdict(int))
    cell_label = {}
    for inc in filtered:
        names = {}
        for e in inc.get("entities") or []:
            if e.get("role") != "target":
                continue
            norm = (e.get("normalized_name") or e.get("name") or "").strip().lower()
            if norm:
                names.setdefault(norm, e.get("name") or norm)
        if not names:
            continue
        for t in set(inc.get("targets") or []):
            for a in set(inc["actors"] or ["Unknown"]):
                for norm, name in names.items():
                    cell_names[f"{a}|||{t}"][norm] += 1
                    cell_label.setdefault(norm, name)
    target_names = {
        key: [{"name": cell_label[n], "normalized_name": n, "count": c}
              for n, c in sorted(bucket.items(), key=lambda kv: (-kv[1], kv[0]))[:15]]
        for key, bucket in cell_names.items()
    }

    # --- Flow rows for the Sankey: actor -> incident type -> target type or
    # country. Each incident counts once per (actor, type, end) path, so the
    # bands into and out of every incident-type node balance exactly.
    flow_t = defaultdict(int)
    flow_c = defaultdict(int)
    for inc in filtered:
        actors_ = set(inc["actors"] or ["Unknown"])
        tools_ = set(inc["tools"] or ["Unspecified"])
        targets_ = set(inc.get("targets") or ["Not yet classified"])
        countries_ = set(inc["countries"] or ["Unspecified"])
        for a in actors_:
            for t in tools_:
                for x in targets_:
                    flow_t[(a, t, x)] += 1
                for x in countries_:
                    flow_c[(a, t, x)] += 1
    flow_rows = {
        "target": [{"actor": a, "tool": t, "to": x, "count": c} for (a, t, x), c in flow_t.items()],
        "country": [{"actor": a, "tool": t, "to": x, "count": c} for (a, t, x), c in flow_c.items()],
    }

    # --- TTPs x actor, grouped by incident type (TTPs only under their parent type) ---
    ttp_by_type = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
    for inc in filtered:
        for ttp in (inc.get("ttps") or []):
            parent = _TTP_PARENT.get(ttp)
            if parent:
                for a in (inc["actors"] or ["Unknown"]):
                    ttp_by_type[parent][ttp][a] += 1
    ttp_rows = {}
    for tool, ttps in ttp_by_type.items():
        ttp_rows[tool] = [{"ttp": ttp, "actor": a, "count": c}
                          for ttp, actors in ttps.items() for a, c in actors.items()]

    # --- Entity chord + table aggregation ---
    # Build per-entity records (incidents touched, co-occurrers, activity by
    # year) and pairwise co-occurrence counts for the chord diagram. All
    # filtered locally so chord/table reflect the current filter set without
    # an extra round-trip to the incident-manager.
    by_entity: dict = defaultdict(lambda: {
        "name": None, "type": None, "roles": set(),
        "incidents": [],
    })
    pair_counts: dict = defaultdict(int)

    for inc in filtered:
        ents = inc.get("entities") or []
        # First pass: register each entity
        norms = []
        for e in ents:
            norm = (e.get("normalized_name") or e.get("name") or "").strip().lower()
            if not norm:
                continue
            norms.append(norm)
            rec = by_entity[norm]
            if rec["name"] is None:
                rec["name"] = e.get("name") or norm
                rec["type"] = e.get("entity_type")
            if e.get("role"):
                rec["roles"].add(e.get("role"))

        # Second pass: record co-occurrence + activity per entity
        unique_norms = list(dict.fromkeys(norms))  # preserve order, dedupe
        for n in unique_norms:
            others = [o for o in unique_norms if o != n]
            by_entity[n]["incidents"].append({
                "year": inc.get("start_year"),
                "co": others,
            })

        # Pair counts (sorted tuple key, each pair counted once per incident)
        for i, a in enumerate(unique_norms):
            for b in unique_norms[i + 1:]:
                key = tuple(sorted((a, b)))
                pair_counts[key] += 1

    entity_rows = []
    for norm, rec in by_entity.items():
        total = len(rec["incidents"])
        activity = defaultdict(int)
        co = defaultdict(int)
        for ir in rec["incidents"]:
            if ir["year"]:
                activity[ir["year"]] += 1
            for o in ir["co"]:
                co[o] += 1
        top_co = sorted(co.items(), key=lambda kv: -kv[1])[:5]
        entity_rows.append({
            "normalized_name": norm,
            "name": rec["name"],
            "type": rec["type"],
            "roles": sorted(rec["roles"]),
            "total": total,
            "top_co": [
                {
                    "normalized_name": cn,
                    "name": (by_entity.get(cn, {}).get("name") or cn),
                    "type": by_entity.get(cn, {}).get("type"),
                    "count": cnt,
                }
                for cn, cnt in top_co
            ],
            "activity": [{"year": y, "count": c} for y, c in sorted(activity.items())],
        })
    entity_rows.sort(key=lambda r: -r["total"])

    chord_pairs_out = [
        {"a": a, "b": b, "count": cnt}
        for (a, b), cnt in pair_counts.items()
    ]

    # --- Country x actor (for map) ---
    cxa = defaultdict(lambda: defaultdict(int))
    for inc in filtered:
        for c in (inc["countries"] or []):
            for a in (inc["actors"] or ["Unknown"]):
                cxa[c][a] += 1
    country_rows = [{"country": c, "actor": a, "count": cnt}
                    for c, bucket in cxa.items() for a, cnt in bucket.items()]

    # --- Unique-incident counts per Sankey node label ---
    # The Sankey link weights above multiply across (type x actor x country)
    # combinations, which is right for visual proportion. But the labels
    # under each node should report unique-incident counts so they line up
    # with the headline filter total. Build those buckets here, deduping
    # per incident.
    unique_actor: dict = defaultdict(int)
    unique_tool: dict = defaultdict(int)
    unique_country: dict = defaultdict(int)
    unique_target: dict = defaultdict(int)
    for inc in filtered:
        for t in set(inc.get("targets") or ["Not yet classified"]):
            unique_target[t] += 1
        for a in set(inc["actors"] or ["Unknown"]):
            unique_actor[a] += 1
        for t in set(inc["tools"] or ["Unspecified"]):
            unique_tool[t] += 1
        for c in set(inc["countries"] or []):
            unique_country[c] += 1
    sankey_node_counts = {
        "actor": dict(unique_actor),
        "tool": dict(unique_tool),
        "country": dict(unique_country),
        "target": dict(unique_target),
    }

    # --- Multilateral-target breakdown -----------------------------------
    # MULTILATERAL incidents get bucketed into EU / NATO / Other using a
    # keyword scan over title+summary. Precedence is EU > NATO > Other so
    # an incident is counted exactly once. Each bucket carries a per-actor
    # subcount so the frontend can render an actor-colored stacked bar.
    multilateral_buckets = {
        "EU": {"_total": 0},
        "NATO": {"_total": 0},
        "Other": {"_total": 0},
    }
    for inc in filtered:
        group = _multilateral_group(inc)
        if not group:
            continue
        bucket = multilateral_buckets[group]
        bucket["_total"] += 1
        for actor in (inc.get("actors") or ["Unknown"]):
            bucket[actor] = bucket.get(actor, 0) + 1

    # Pagination
    total = len(filtered)
    start_idx = (page - 1) * page_size
    page_items = filtered[start_idx: start_idx + page_size]

    # Surface any country that has incidents but no centroid — those would be
    # silently dropped by the map's `if (!m) continue;`. Log loudly and ship
    # the set in the response so the frontend can warn too.
    served_countries = {r["country"] for r in country_rows if r.get("country")}
    unmapped_countries = sorted(served_countries - set(COUNTRY_CENTROIDS.keys()) - MULTILATERAL_CODES)
    if unmapped_countries:
        app.logger.warning(
            "Incidents reference countries with no centroid (won't appear on the map): %s. "
            "Add to COUNTRY_CENTROIDS in app.py.", ", ".join(unmapped_countries),
        )

    return jsonify({
        "total": total,
        "page": page,
        "page_size": page_size,
        "incidents": page_items,
        "volume_over_time": volume_rows,
        "stacked": stacked_rows,
        "target_actor": target_rows,
        "target_unclassified": dict(unclassified_targets),
        "target_names": target_names,
        "flow": flow_rows,
        "ttp_by_type": ttp_rows,
        "country_actor": country_rows,
        "country_meta": COUNTRY_CENTROIDS,
        "unmapped_countries": unmapped_countries,
        "sankey_node_counts": sankey_node_counts,
        "entity_chord": chord_pairs_out,
        "entity_table": entity_rows,
        "multilateral_breakdown": multilateral_buckets,
        "data_last_updated": _cache.get("last_updated"),
    })


@app.route("/incident/<path:identifier>")
def incident_detail(identifier):
    """Individual incident page — matches by UUID or slug."""
    incidents = _fetch_all_incidents()
    # Try UUID match first, then slug match
    inc = next((i for i in incidents if i["id"] == identifier), None)
    if inc is None:
        inc = next((i for i in incidents if i.get("slug") == identifier), None)
    if inc is None:
        return "Incident not found", 404
    if "application/json" in (request.headers.get("Accept") or ""):
        return jsonify(inc)
    return render_template("index.html", is_admin=session.get("admin", False),
                           prefill_incident=inc)


@app.route("/sitemap.xml")
def sitemap():
    incidents = _fetch_all_incidents()
    xml = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    xml.append(f'  <url><loc>{request.host_url}</loc><priority>1.0</priority></url>')
    xml.append(f'  <url><loc>{request.host_url}methodology</loc><priority>0.5</priority></url>')
    for inc in incidents:
        slug = inc.get("slug") or inc["id"]
        xml.append(f'  <url><loc>{request.host_url}incident/{slug}</loc></url>')
    xml.append('</urlset>')
    return Response("\n".join(xml), mimetype="application/xml")


@app.route("/robots.txt")
def robots():
    lines = [
        "User-agent: *",
        "Allow: /",
        "Disallow: /api/",
        "Disallow: /ait_admin",
        f"Sitemap: {request.host_url}sitemap.xml",
    ]
    return Response("\n".join(lines) + "\n", mimetype="text/plain")


@app.route("/methodology")
def methodology():
    return render_template("methodology.html")


@app.route("/privacy")
def privacy():
    return render_template("privacy.html")


@app.route("/terms")
def terms():
    return render_template("terms.html")


@app.route("/accessibility")
def accessibility():
    return render_template("accessibility.html")


@app.route("/.well-known/security.txt")
def security_txt():
    body = (
        "Contact: mailto:info@isdglobal.org\n"
        "Contact: https://www.isdglobal.org/contact/\n"
        "Expires: 2027-05-27T00:00:00Z\n"
        "Preferred-Languages: en\n"
        "Canonical: " + request.url_root.rstrip("/") + "/.well-known/security.txt\n"
        "Policy: " + request.url_root.rstrip("/") + "/privacy\n"
    )
    return Response(body, mimetype="text/plain")


@app.after_request
def _security_headers(response):
    # Don't add these to JSON API responses' Content-Type guesswork — they're
    # safe on all responses, but the noisier ones are scoped to HTML.
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
    )
    # HSTS is only meaningful over HTTPS; let the proxy/CDN strip if not.
    response.headers.setdefault(
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains"
    )
    return response


# ---------------------------------------------------------------------------
# Error pages: each HTTP status gets a quip pool themed to the tracker's
# incident types — 500/502/503 lean cyber_operations (destructive attack,
# supply chain, DDoS), 429 leans information_manipulation (inauthentic
# amplification), 403/401 lean civil_society_subversion (transnational
# repression, agent recruitment), 400 leans fabricated content. Targets are
# the state-level actors we already track; never victims or bystander countries.
# ---------------------------------------------------------------------------

_QUIPS_BY_CODE: dict[int, list[str]] = {
    400: [  # Bad Request — information_manipulation / fabricated content
        "Your request didn't parse. Most state-media articles don't either.",
        "Bad request. Try again with less disinformation.",
        "We can't make sense of this input. Neither could the fact-checkers.",
        "Invalid payload. Fabricate it more professionally next time.",
    ],
    401: [  # Unauthorized — civil_society_subversion / agent recruitment
        "Authentication required. GRU handlers usually DM openly these days.",
        "You're not signed in. Surprisingly, the IRGC noticed first.",
        "Not logged in. Consider pretending to be a LinkedIn recruiter instead.",
    ],
    403: [  # Forbidden — civil_society_subversion / transnational repression
        "Access denied. This is what transnational repression feels like, on a much smaller scale.",
        "Forbidden. No family members were contacted. Consider yourself lucky.",
        "You can't see this. Try setting up an unofficial overseas police station.",
        "Not for you. The Ministry of State Security would be proud.",
    ],
    404: [  # Not Found — broad, all six incident types
        # Russia
        "Putin probably stole it.",
        "The GRU denies all knowledge of this URL.",
        "Fancy Bear says this page is definitely not in anyone's inbox.",
        "This URL was last seen near an unmarked Telegram channel.",
        "Nord Stream couldn't find it either.",
        "Kremlin archives are not publicly accessible. Neither is this page.",
        "Sandworm insists the page is still intact. It is not.",
        "This page has gone on a very long, very unfortunate walk.",
        "Doppelganger cloned it, badly. You got the real one. It's gone.",
        # China
        "Xi has decided this page does not exist.",
        "United Front is working on a more patriotic version.",
        "APT41 may have moved it to a more convenient C2 server.",
        "The Great Firewall would like a word about your URL.",
        "This content is currently attending re-education.",
        "Ministry of State Security says everything is fine. It usually is.",
        "Volt Typhoon has opinions about your routing.",
        # Iran
        "The IRGC has redirected you to a totally legitimate oil tanker.",
        "Charming Kitten sent you a LinkedIn request instead.",
        "This page is being held without comment in a Tehran data center.",
        "MOIS would love to discuss this URL over a coffee. Here. Now. Alone.",
        # North Korea
        "Lazarus Group would like you to install this helpful PDF reader.",
        "Kim says this is the greatest 404 page ever produced.",
        "The page was seized as partial payment toward a missile program.",
        "IT workers in fake Malibu addresses are handling your ticket.",
        # Belarus
        "Lukashenko won another election instead of loading this page.",
        "Try again via Minsk, comrade.",
        # Actor-neutral
        "This page has been disappeared. Nothing suspicious.",
        "The Ministry of Truth is reviewing your request.",
        "Content last seen crossing a border. It was not smiling.",
        "This URL has been sanctions-evaded.",
        "State media insists this page is fine. State media has a track record.",
        "Deepfake detection is inconclusive. This page is either missing or isn't.",
        "This URL has been merged into a more favorable narrative.",
    ],
    418: [  # I'm a Teapot — RFC 2324 respected, incident-themed
        "I'm a teapot. Short, stout, and state-owned.",
        "RFC 2324 compliant. Also compliant with three sanctions regimes.",
        "Don't accept tea from unfamiliar states.",
        "The samovar has boiled over. Attribution pending.",
        "No coffee. No code. Just Earl Grey and plausible deniability.",
        "This endpoint brews only disinformation.",
        "418 I'm a teapot. FSB I'm a teapot. GRU I'm a teapot. Nothing to see here.",
    ],
    429: [  # Too Many Requests — information_manipulation / inauthentic amplification
        "Too many requests. The Internet Research Agency used to operate at this pace.",
        "Slow down — you're coordinated-inauthentically-amplifying us.",
        "Rate limit exceeded. Even Doppelganger takes breaks.",
        "That's a lot of traffic from one IP. Are you a troll farm? Be honest.",
        "Throttled. 50,000 bot accounts are experiencing similar delays.",
    ],
    451: [  # Unavailable For Legal Reasons — economic_coercion / sanctions
        "Unavailable for legal reasons. Also: sanctions.",
        "Blocked. Consider sending a strongly-worded diplomatic note.",
        "This content is restricted. Not by us — by treaty.",
        "OFAC regrets to inform you this page is on the SDN list.",
    ],
    500: [  # Internal Server Error — cyber_operations / destructive attack
        "The backend tripped. APT28 denies involvement.",
        "Internal server error. Must be Sandworm again.",
        "We're experiencing technical difficulties. So is Moscow.",
        "Server outage. Lazarus Group hopes you'll consider paying the ransom.",
        "Something broke. Probably a supply chain compromise.",
        "The database is fine. That's also what NotPetya said.",
        "Our backend is undergoing a brief, totally voluntary retraining.",
        "The server has asked for asylum. It will be back shortly.",
        "BlackEnergy regrets any inconvenience.",
    ],
    502: [  # Bad Gateway — cyber_operations / supply chain
        "Upstream didn't respond. SolarWinds flashbacks.",
        "Bad gateway. Could be a supply chain hiccup. Could be Volt Typhoon. Could be both.",
        "Our dependency chain is under review. Again.",
        "A vendor we trusted has let us down. We're shocked. Shocked.",
    ],
    503: [  # Service Unavailable — cyber_operations / DDoS
        "Someone's flooding us with traffic. GRU Unit 74455 sends its regards.",
        "Service unavailable. 50,000 bots say hi.",
        "Classic DDoS. Not our first rodeo.",
        "Volumetric attack suspected. Routing through the waiting room.",
        "The servers are overwhelmed. So was Estonia in 2007.",
        "Temporarily down. NoName057(16) is claiming credit on Telegram, as usual.",
    ],
}

_FALLBACK_QUIP = "Something went wrong. Authoritarians are rarely involved in minor IT outages. Usually."


def _random_quip(code: int) -> str:
    return random.choice(_QUIPS_BY_CODE.get(code, [_FALLBACK_QUIP]))


def _error_context(code: int, title: str, detail: str) -> dict:
    return {"code": code, "title": title, "detail": detail, "quip": _random_quip(code)}


@app.errorhandler(400)
def bad_request(_err):
    return render_template("error.html", **_error_context(
        400, "Bad Request",
        "The request didn't look like anything we could work with.")), 400


@app.errorhandler(403)
def forbidden(_err):
    return render_template("error.html", **_error_context(
        403, "Forbidden",
        "You don't have access to this resource.")), 403


@app.errorhandler(404)
def not_found(_err):
    return render_template("error.html", **_error_context(
        404, "Not Found",
        "That incident doesn't exist — or it may have been merged into another.")), 404


@app.errorhandler(500)
def server_error(_err):
    return render_template("error.html", **_error_context(
        500, "Internal Server Error",
        "Something on our end broke. We've been notified.")), 500


# 502/503 are usually produced by the reverse proxy ahead of Flask, but we
# register handlers so if anything inside the app raises these codes the
# themed template renders too.
@app.errorhandler(502)
def bad_gateway(_err):
    return render_template("error.html", **_error_context(
        502, "Bad Gateway",
        "Something we depend on isn't responding right now.")), 502


@app.errorhandler(503)
def service_unavailable(_err):
    return render_template("error.html", **_error_context(
        503, "Service Unavailable",
        "We're temporarily offline. Try again shortly.")), 503


@app.errorhandler(418)
def teapot(_err):
    return render_template("error.html", **_error_context(
        418, "I'm a Teapot",
        "The server is a teapot. The request was for coffee. See RFC 2324.")), 418


@app.errorhandler(429)
def too_many(_err):
    return render_template("error.html", **_error_context(
        429, "Too Many Requests",
        "You're requesting pages faster than we're serving them.")), 429


# RFC 2324 easter egg — if anyone pokes at /brew-coffee we honor the spec.
@app.route("/brew-coffee")
def brew_coffee():
    abort(418)


@app.route("/api/entities/network")
def api_entity_network():
    """Proxy to incident-manager entity network endpoint, forwarding filters.

    Display names (e.g. "Russia", "United States", "Cyber Operations") come in
    on the query string and must be converted back to the storage keys
    ("russia", "US", "cyber_operations") that the incident-manager indexes on.
    """
    def parse_multi(name):
        v = request.args.get(name, "").strip()
        return [s.strip() for s in v.split(",") if s.strip()] if v else []

    # Reverse lookup: display name -> storage key
    actor_key = {v: k for k, v in ACTOR_DISPLAY.items()}
    country_key = {v: k for k, v in COUNTRY_NAMES.items()}
    tool_key = {v: k for k, v in TOOL_DISPLAY.items()}

    threat_actors = [actor_key.get(a, a.lower()) for a in parse_multi("actors")]
    target_countries = [country_key.get(c, c) for c in parse_multi("countries")]
    incident_types = [tool_key.get(t, t.lower().replace(" ", "_")) for t in parse_multi("tools")]

    params: list[tuple[str, str]] = [("status", "approved")]
    for a in threat_actors:
        params.append(("threat_actors", a))
    for c in target_countries:
        params.append(("target_countries", c))
    for t in incident_types:
        params.append(("incident_types", t))
    if request.args.get("start"):
        params.append(("start_year", request.args.get("start")))
    if request.args.get("end"):
        params.append(("end_year", request.args.get("end")))

    try:
        resp = _http_client.get(f"{IM_URL}/entities/network", params=params)
        resp.raise_for_status()
        return jsonify(resp.json())
    except Exception as e:
        app.logger.error(f"Entity network fetch failed: {e}")
        return jsonify({"nodes": [], "edges": []})


@app.route("/ait_admin")
def ait_admin():
    return redirect(REVIEW_UI_URL)


@app.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    if request.method == "POST" and request.form.get("password") == os.environ.get("ADMIN_PASSWORD"):
        session["admin"] = True
        return redirect(url_for("index"))
    return render_template("admin_login.html", err="Incorrect password." if request.method == "POST" else None)


# ---------------------------------------------------------------------------
# Exports
# ---------------------------------------------------------------------------

def _build_export_df(filters):
    all_inc = _fetch_all_incidents()
    filtered = _filter_incidents(all_inc, filters)
    return pd.DataFrame([{
        "id": inc["id"],
        "title": inc["title"],
        "start_year": inc["start_year"],
        "end_year": inc["end_year"],
        "actors": "; ".join(inc["actors"]),
        "countries": "; ".join(inc["countries"]),
        "incident_types": "; ".join(inc["tools"]),
        "target_types": "; ".join(inc.get("targets") or []),
        "ttps": "; ".join(inc.get("ttps") or []),
        "source_urls": "; ".join(inc["source_urls"]),
        "source_count": inc["source_count"],
        "summary": inc["summary"],
        "attribution_basis": inc["attribution_basis"],
        "campaign_name": inc["campaign_name"],
        "confidence_score": inc["confidence_score"],
        "source": inc.get("source"),
    } for inc in filtered])


def _parse_export_filters():
    def pm(n):
        v = request.args.get(n, "").strip()
        return [s.strip() for s in v.split(",") if s.strip()] if v else []
    s = request.args.get("start")
    e = request.args.get("end")
    return {
        "start": int(s) if s else None, "end": int(e) if e else None,
        "actors": pm("actors"), "countries": pm("countries"),
        "tools": pm("tools"), "targets": pm("targets"), "entities": pm("entities"),
        "ttp": request.args.get("ttp", "").strip() or None,
        "q": request.args.get("q", "").strip() or None,
        "region": request.args.get("region", "").strip() or None,
        "mgroup": request.args.get("mgroup", "").strip() or None,
    }


@app.route("/export/incidents.csv")
def export_csv():
    df = _build_export_df(_parse_export_filters())
    buf = StringIO()
    df.to_csv(buf, index=False)
    return Response(buf.getvalue().encode("utf-8-sig"), headers={
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="ait_incidents.csv"',
    })


@app.route("/export/incidents.xlsx")
def export_xlsx():
    df = _build_export_df(_parse_export_filters())
    bio = BytesIO()
    with pd.ExcelWriter(bio, engine="openpyxl") as w:
        df.to_excel(w, index=False, sheet_name="incidents")
        ws = w.sheets["incidents"]
        ws.auto_filter.ref = ws.dimensions
        ws.freeze_panes = "A2"
    bio.seek(0)
    return send_file(bio, as_attachment=True, download_name="ait_incidents.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


# ---------------------------------------------------------------------------
# Debug / monitoring endpoints
# ---------------------------------------------------------------------------

@app.route("/debug/health")
def debug_health():
    """Quick health check — no external calls."""
    import gc
    import resource
    mem_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024  # Linux: KB -> MB
    return jsonify({
        "status": "ok",
        "memory_mb": round(mem_mb, 1),
        "cache_incidents": len(_cache.get("data") or []),
        "cache_age_s": round(time.time() - _cache["ts"], 1) if _cache["ts"] else None,
        "stats_cache_age_s": round(time.time() - _stats_cache["ts"], 1) if _stats_cache["ts"] else None,
        "gc_counts": gc.get_count(),
        "gc_objects": len(gc.get_objects()),
    })


@app.route("/debug/memory")
def debug_memory():
    """Memory snapshot using tracemalloc."""
    import tracemalloc
    if not tracemalloc.is_tracing():
        tracemalloc.start()
        return jsonify({"status": "tracemalloc started, refresh in 30s for snapshot"})

    snapshot = tracemalloc.take_snapshot()
    top = snapshot.statistics("lineno")[:20]
    return jsonify({
        "current_mb": round(tracemalloc.get_traced_memory()[0] / 1024 / 1024, 2),
        "peak_mb": round(tracemalloc.get_traced_memory()[1] / 1024 / 1024, 2),
        "top_allocations": [
            {"file": str(s.traceback), "size_kb": round(s.size / 1024, 1), "count": s.count}
            for s in top
        ],
    })


@app.route("/debug/connections")
def debug_connections():
    """Check httpx connection pool status."""
    pool = _http_client._transport._pool
    return jsonify({
        "connections_in_pool": len(pool._connections) if hasattr(pool, '_connections') else "unknown",
        "requests_count": getattr(pool, '_request_count', 'unknown'),
    })


if __name__ == "__main__":
    app.run(debug=True, port=5001)
