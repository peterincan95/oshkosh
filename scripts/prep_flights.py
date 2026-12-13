"""
Turn the airshow flights into trail data for the app.

Run (from the oshkosh folder), after filter_airshow.py and prep_terrain.py:
  .venv/Scripts/python -I scripts/prep_flights.py

Inputs:  data/oshkosh_2026_airshow.parquet
         scripts/.cache/heights_*.npy + public/data/terrain.json (from prep_terrain.py)
Outputs (public/data/):
  flights.bin   float32 [x, y, z, t] per point, grouped by track (one track per flight_id),
                tracks sorted by start time, each track sorted by t
  meta.json     startTime, duration, origin, roles, tracks [{ start, count, tStart, tEnd, role, a }],
                aircraft [[tail, type, owner, class], ...] (track.a indexes it; one row per
                airframe). class is the ICAO type description, e.g. L2J = landplane, 2 engines,
                jet (from data/icao_aircraft_types2.js, the tar1090-db type table)
                and terrain (a copy of terrain.json)

Coordinates: UTM zone 16N (EPSG:32616), in metres from the KOSH reference point:
x = east, y = height above the KOSH field elevation, z = south (three.js: north is -z).
t = seconds since START.

Only flights that touch KOSH or the seaplane base are kept (KATW / KFLD flights stay in only if
they also fly to or from Oshkosh), and only from START on: earlier points are cut off.

Height: barometric altitude is pressure altitude (29.92 inHg), which is off from true altitude
by the day's weather (here up to ~±250 ft). Each hour's offset is the median barometric
altitude, above site elevation, of the arrivals' last airborne points at the airshow sites
(departures' first airborne points are often already climbing, so they're left out); hours without enough of them take the nearest hour's value. Heights are
then smoothed a little and kept at least MIN_HEIGHT above the terrain mesh.

Two kinds of altitude glitch are fixed first, by filling in the altitude from the neighbours:
false "on ground" flags mid-flight (short ground runs with the aircraft well up on both sides,
which would pull the track down to the terrain), and altitude encoding errors (a point or a
few that jump hundreds or thousands of feet and straight back, faster than any aircraft climbs). Ground points sit
on the mesh.

Tracks are simplified (time-aware Douglas-Peucker: a point is dropped when the line between
its neighbours passes within TOLERANCE metres of where the aircraft was at that moment), stale
positions are dropped, and single-point spikes faster than MAX_SPEED are removed.
"""

import gzip
import json
import re
from datetime import datetime, timezone
from pathlib import Path

import duckdb
import numpy as np
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "oshkosh_2026_airshow.parquet"
TYPES = ROOT / "data" / "icao_aircraft_types2.js"   # gzipped JSON {type: [name, class, wtc]}
OUT = ROOT / "public" / "data"

START = datetime(2026, 7, 17, 11, 30, tzinfo=timezone.utc)  # 06:30 CDT 17 Jul
END = datetime(2026, 7, 28, 5, tzinfo=timezone.utc)       # 24:00 CDT 27 Jul
KOSH_LAT, KOSH_LON = 43.9844, -88.5570
FIELD_ELEV_FT = 808                  # KOSH; world y = 0 at this height
SITE_ELEV_FT = {"KOSH": 808, "SEAPLANE": 747, "KATW": 918, "KFLD": 808}
FT = 0.3048

TOLERANCE = 6.0      # m, simplification
MAX_SPEED = 350.0    # m/s, spikes faster than this (in and out) are dropped
ALT_SMOOTH = 5       # samples, centred moving average on height
MIN_HEIGHT = 3.0     # m above the terrain for airborne points
MIN_OFFSET_SAMPLES = 8
# Altitude glitches, fixed before smoothing (their altitude is filled in from the neighbours):
FLICKER_MAX = 30.0        # s — "on ground" runs shorter than this mid-flight are a false flag…
FLICKER_AGL = 500 * FT    # …when the points either side are at least this high above the terrain,
FLICKER_FAST_AGL = 150 * FT   # or at least this high and left / regained faster than FLICKER_RATE
FLICKER_RATE = 50 * FT    # m/s (3,000 ft/min; a landing descends at 500-1,000)
JUMP_DEV = 300 * FT       # m — a run this far above or below both neighbours…
JUMP_RATE = 100 * FT      # m/s — …entered and left faster than this (6,000 ft/min)…
JUMP_MAX_POINTS = 10      # …and at most this many points
JUMP_MAX_TIME = 60.0      # s and this long is an altitude encoding error

ROLES = ["arrival", "departure", "local", "pass", "ground"]

# FAA registry text is upper case; these words stay that way when it is title-cased
KEEP_UPPER = {"LLC", "LP", "LLP", "II", "III", "IV", "USA", "US", "PC", "PLLC", "NA", "DBA",
              "FBO", "EAA", "CAP", "AG", "BV", "PA", "OK", "TX", "NE", "SE", "NW", "SW", "DC", "UK", "GA"}


def tidy(text):
    """Title-case the all-caps words of registry text, leaving codes (words with digits) and
    abbreviations."""
    out = []
    for w in (text or "").split(" "):
        bare = w.strip(",.&()")
        if bare in KEEP_UPPER or any(c.isdigit() for c in w) or w != w.upper():
            out.append(w)
        else:
            # capital after the start and after - & / ' ( . : "T&S" -> "T&S", "O'NEIL" -> "O'Neil"
            # (but not a final 's: "CAPTAIN'S" -> "Captain's")
            out.append(re.sub(r"(^|[-&/(.]|'(?!s\b))([a-z])", lambda m: m.group(1) + m.group(2).upper(), w.lower()))
    return " ".join(out)


def aircraft_table(con, t0):
    """Per flight_id: index into a table of [tail, type, owner, class] rows, one per airframe."""
    classes = {k: v[1] for k, v in json.loads(gzip.open(TYPES).read()).items()}
    rows = con.execute(f"""
        SELECT flight_id, any_value(icao),
               max(NULLIF(registration, '')), max(NULLIF(flight, '')),
               max(NULLIF(type, '')), max(NULLIF(description, '')), max(NULLIF(owner_operator, ''))
        FROM read_parquet('{SRC.as_posix()}')
        WHERE stale = 0 AND unix_ts >= {t0} AND site IN {KEEP_SITES}
        GROUP BY flight_id
    """).fetchall()
    table, index, by_flight = [], {}, {}
    for fid, icao, reg, callsign, typ, desc, owner in rows:
        tail = reg or (callsign or "").strip() or (icao or "").lstrip("~").upper()
        kind = tidy(desc) if desc else (typ or "")
        if desc and typ and typ.upper() not in kind.upper().replace("-", ""):
            kind = f"{kind} ({typ})"
        row = (tail, kind, tidy(owner), classes.get(typ or "", ""))
        if row not in index:
            index[row] = len(table)
            table.append(list(row))
        by_flight[fid] = index[row]
    return table, by_flight
KEEP_SITES = ("KOSH", "SEAPLANE")   # flights whose first-priority site is one of these


def terrain_sampler():
    """Height of the terrain mesh (m above the field elevation) at world x / z, bilinear on each
    level's mesh grid like terrain.js, narrow level first."""
    cache = ROOT / "scripts" / ".cache"
    tj = json.loads((OUT / "terrain.json").read_text(encoding="utf-8"))
    levels = []
    for name in ("narrow", "wide"):
        lv = tj[name]
        h = np.load(cache / f"heights_{name}.npy")[::lv["meshStep"], ::lv["meshStep"]]
        levels.append((lv, h.astype(np.float64)))

    def sample(x, z):
        out = np.zeros_like(x)
        done = np.zeros(len(x), bool)
        for lv, h in levels:
            rows, cols = h.shape
            inside = ~done & (x >= lv["xMin"]) & (x <= lv["xMax"]) & (z >= lv["zMin"]) & (z <= lv["zMax"])
            fc = (x[inside] - lv["xMin"]) / (lv["xMax"] - lv["xMin"]) * (cols - 1)
            fr = (z[inside] - lv["zMin"]) / (lv["zMax"] - lv["zMin"]) * (rows - 1)
            c0 = np.minimum(np.floor(fc).astype(int), cols - 2)
            r0 = np.minimum(np.floor(fr).astype(int), rows - 2)
            tc, tr = fc - c0, fr - r0
            top = h[r0, c0] + (h[r0, c0 + 1] - h[r0, c0]) * tc
            bot = h[r0 + 1, c0] + (h[r0 + 1, c0 + 1] - h[r0 + 1, c0]) * tc
            out[inside] = top + (bot - top) * tr
            done |= inside
        return out
    return sample


def baro_offsets(con, t0):
    """Hourly barometric offset (ft) from touchdowns at the sites."""
    case = " ".join(f"WHEN '{k}' THEN {v}" for k, v in SITE_ELEV_FT.items())
    rows = con.execute(f"""
        WITH ends AS (
          SELECT flight_role, site, from_site, to_site,
                 arg_max(alt_baro_ft, unix_ts) AS last_alt, max(unix_ts) AS last_t,
                 arg_min(alt_baro_ft, unix_ts) AS first_alt, min(unix_ts) AS first_t
          FROM read_parquet('{SRC.as_posix()}') WHERE on_ground = 0 AND stale = 0
          GROUP BY flight_id, flight_role, site, from_site, to_site
        ), samples AS (
          SELECT last_t AS t, last_alt - (CASE to_site {case} END) AS off FROM ends
            WHERE flight_role IN ('arrival', 'local') AND to_site IS NOT NULL
        )
        SELECT floor((t - {t0}) / 3600)::INT AS h, median(off), count(*) FROM samples
        WHERE off IS NOT NULL AND abs(off) < 1500 GROUP BY h ORDER BY h
    """).fetchall()
    hours = int((END - START).total_seconds() // 3600) + 1
    good = {h: off for h, off, n in rows if n >= MIN_OFFSET_SAMPLES and 0 <= h < hours}
    known = np.array(sorted(good))
    out = np.empty(hours)
    for h in range(hours):
        out[h] = good[known[np.abs(known - h).argmin()]]
    return out, len(good)


def simplify(x, y, z, t, tol):
    """Indices kept by time-aware Douglas-Peucker (synchronized euclidean distance)."""
    n = len(t)
    if n <= 2:
        return np.arange(n)
    keep = np.zeros(n, bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j - i < 2:
            continue
        k = slice(i + 1, j)
        dt = t[j] - t[i]
        f = (t[k] - t[i]) / dt if dt > 0 else np.zeros(j - i - 1)
        d2 = ((x[i] + (x[j] - x[i]) * f - x[k]) ** 2 + (y[i] + (y[j] - y[i]) * f - y[k]) ** 2
              + (z[i] + (z[j] - z[i]) * f - z[k]) ** 2)
        m = int(d2.argmax())
        if d2[m] > tol * tol:
            m += i + 1
            keep[m] = True
            stack.append((i, m))
            stack.append((m, j))
    return np.flatnonzero(keep)


def despike(x, z, t):
    """Mask that drops single points reached and left faster than MAX_SPEED."""
    ok = np.ones(len(t), bool)
    if len(t) < 3:
        return ok
    dt = np.maximum(np.diff(t), 0.5)
    v = np.hypot(np.diff(x), np.diff(z)) / dt
    spike = (v[:-1] > MAX_SPEED) & (v[1:] > MAX_SPEED)
    ok[1:-1] = ~spike
    return ok


def unflicker(g, h, gh, t):
    """Clear false "on ground" flags mid-flight: ground runs shorter than FLICKER_MAX between
    airborne points at least FLICKER_AGL above the terrain, or at least FLICKER_FAST_AGL above
    it and dropping to / climbing from the ground faster than FLICKER_RATE. Their heights become
    NaN, to be filled in from the neighbours. Changes g and h in place; returns the number of
    runs."""
    n = 0
    edges = np.flatnonzero(np.diff(g.astype(np.int8)))
    for a in edges[g[edges + 1]] + 1:                  # first point of each ground run
        b = a
        while b < len(g) and g[b]:
            b += 1
        if a == 0 or b == len(g) or t[b - 1] - t[a] >= FLICKER_MAX:
            continue
        up_before, up_after = h[a - 1] - gh[a - 1], h[b] - gh[b]    # NaN compares False
        fast = (up_before / max(t[a] - t[a - 1], 0.5) > FLICKER_RATE
                and up_after / max(t[b] - t[b - 1], 0.5) > FLICKER_RATE)
        if min(up_before, up_after) >= (FLICKER_FAST_AGL if fast else FLICKER_AGL):
            g[a:b] = False
            h[a:b] = np.nan
            n += 1
    return n


def dejump(h, t):
    """Mask of points in altitude jumps: runs of up to JUMP_MAX_POINTS (and JUMP_MAX_TIME)
    that sit more than JUMP_DEV above or below both neighbours, entered and left faster than
    JUMP_RATE. h and t are one flight's airborne points with a height."""
    bad = np.zeros(len(h), bool)
    rate = np.abs(np.diff(h)) / np.maximum(np.diff(t), 0.5)        # rate[k]: point k -> k+1
    for w in range(1, JUMP_MAX_POINTS + 1):
        m = len(h) - w - 1                                         # runs i..i+w-1, i = 1..m
        if m < 1:
            break
        win = np.lib.stride_tricks.sliding_window_view(h[1:-1], w)[:m]
        lo, hi = win.min(1), win.max(1)
        before, after = h[:m], h[w + 1:w + 1 + m]
        above = lo - np.maximum(before, after) > JUMP_DEV
        below = np.minimum(before, after) - hi > JUMP_DEV
        fast = (rate[:m] > JUMP_RATE) & (rate[w:w + m] > JUMP_RATE)
        short = t[w:w + m] - t[1:1 + m] <= JUMP_MAX_TIME
        for i in np.flatnonzero((above | below) & fast & short) + 1:
            bad[i:i + w] = True
    return bad


def smooth(a, w):
    if len(a) < w:
        return a
    pad = w // 2
    p = np.pad(a, pad, mode="edge")
    return np.convolve(p, np.ones(w) / w, mode="valid")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    t0 = START.timestamp()
    con = duckdb.connect()
    offsets, n_hours = baro_offsets(con, t0)
    print(f"baro offset: {n_hours} hours measured, median {np.median(offsets):+.0f} ft, "
          f"range {offsets.min():+.0f} to {offsets.max():+.0f} ft")

    cols = con.execute(f"""
        SELECT flight_id, flight_role, unix_ts, lat, lon, alt_baro_ft, alt_geom_ft, on_ground
        FROM read_parquet('{SRC.as_posix()}')
        WHERE stale = 0 AND unix_ts >= {t0} AND site IN {KEEP_SITES}
        ORDER BY flight_id, unix_ts
    """).fetchnumpy()
    fid = cols["flight_id"]
    t_all = (cols["unix_ts"] - t0).astype(np.float64)
    ground = cols["on_ground"].astype(bool)
    baro = np.where(np.isnan(cols["alt_baro_ft"].astype(float)), np.nan, cols["alt_baro_ft"].astype(float))
    geom = cols["alt_geom_ft"].astype(float)
    print(f"{len(t_all):,} points read")
    aircraft, aircraft_of = aircraft_table(con, t0)
    print(f"{len(aircraft):,} aircraft")

    tf = Transformer.from_crs("EPSG:4326", "EPSG:32616", always_xy=True)
    e0, n0 = tf.transform(KOSH_LON, KOSH_LAT)
    e, n = tf.transform(cols["lon"], cols["lat"])
    x_all = e - e0
    z_all = -(n - n0)
    ground_all = terrain_sampler()(x_all, z_all)

    # Height above the plane, metres. Baro corrected by the hour's offset; geometric altitude
    # (offset to baro by the flight's median difference) fills gaps where baro is missing.
    hour = np.clip((t_all // 3600).astype(int), 0, len(offsets) - 1)
    alt_ft = baro - offsets[hour]
    alt_ft = np.where(np.isnan(alt_ft), geom - offsets[hour], alt_ft)
    h_all = (alt_ft - FIELD_ELEV_FT) * FT

    starts = np.flatnonzero(np.r_[True, fid[1:] != fid[:-1]])
    ends = np.r_[starts[1:], len(fid)]
    role_idx = {r: i for i, r in enumerate(ROLES)}

    tracks, chunks = [], []
    n_flicker = n_jump = 0
    for k, (s, en) in enumerate(zip(starts, ends)):
        if k % 5000 == 0:
            print(f"  flight {k:,}/{len(starts):,}", flush=True)
        x, z, t = x_all[s:en], z_all[s:en], t_all[s:en]
        h, g, gh = h_all[s:en].copy(), ground[s:en], ground_all[s:en]
        ok = despike(x, z, t)
        x, z, t, h, g, gh = x[ok], z[ok], t[ok], h[ok], g[ok], gh[ok]
        if len(t) < 2:
            continue
        g = g.copy()
        n_flicker += unflicker(g, h, gh, t)
        air = np.flatnonzero(~g & ~np.isnan(h))
        jump = dejump(h[air], t[air])
        h[air[jump]] = np.nan
        n_jump += int(jump.sum())
        air = ~g
        if air.any():
            ha = h[air]
            if np.isnan(ha).all():
                ha[:] = gh[air] + MIN_HEIGHT
            else:   # fill gaps by interpolation in time
                good = ~np.isnan(ha)
                ha = np.interp(t[air], t[air][good], ha[good])
            h[air] = np.maximum(smooth(ha, ALT_SMOOTH), gh[air] + MIN_HEIGHT)
        h[g] = gh[g]
        keep = simplify(x, h, z, t, TOLERANCE)
        pts = np.stack([x[keep], h[keep], z[keep], t[keep]], axis=1).astype(np.float32)
        tracks.append({"tStart": float(t[0]), "tEnd": float(t[-1]),
                       "role": role_idx[cols["flight_role"][s]], "id": fid[s], "pts": pts})

    print(f"altitude glitches fixed: {n_flicker:,} false ground flags, {n_jump:,} points in jumps")
    tracks.sort(key=lambda tr: tr["tStart"])
    meta_tracks, offset = [], 0
    for tr in tracks:
        cnt = len(tr["pts"])
        meta_tracks.append({"start": offset, "count": cnt, "tStart": round(tr["tStart"], 1),
                            "tEnd": round(tr["tEnd"], 1), "role": tr["role"], "a": aircraft_of[tr["id"]]})
        chunks.append(tr["pts"])
        offset += cnt
    buf = np.concatenate(chunks)
    (OUT / "flights.bin").write_bytes(buf.tobytes())

    meta = {
        "startTime": START.isoformat().replace("+00:00", "Z"),
        "duration": (END - START).total_seconds(),
        "crs": "EPSG:32616",
        "origin": {"easting": round(e0, 2), "northing": round(n0, 2), "lat": KOSH_LAT, "lon": KOSH_LON,
                   "elevationFt": FIELD_ELEV_FT},
        "roles": ROLES,
        "flights": {"file": "flights.bin", "points": int(len(buf))},
        "tracks": meta_tracks,
        "aircraft": aircraft,
        "terrain": json.loads((OUT / "terrain.json").read_text(encoding="utf-8")),
    }
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    print(f"{len(tracks):,} tracks, {len(buf):,} points after simplification "
          f"({len(buf) / len(t_all):.0%}), flights.bin {buf.nbytes / 1e6:.1f} MB, "
          f"meta.json {(OUT / 'meta.json').stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
