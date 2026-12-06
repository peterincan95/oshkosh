"""
Download adsb.lol daily globe_history archives, keep only the points near KOSH during
AirVenture 2026, and write one CSV per UTC day to data/daily/.

Run (from the oshkosh folder):
  .venv/Scripts/python -I scripts/fetch_and_filter.py

- Source: GitHub releases of adsblol/globe_history_2026, tag v<YYYY.MM.DD>-planes-readsb-prod-0,
  each a tar split into ~2 GB parts holding one gzipped readsb trace_full JSON per aircraft.
- Window: 00:00 CDT 15 Jul to 24:00 CDT 27 Jul 2026 = 05:00 UTC 15 Jul to 05:00 UTC 28 Jul,
  so the UTC days 15-28 Jul are needed.
- Area: within RADIUS_MI statute miles (great circle) of the KOSH reference point.
- Ground points, stale points and every source type are kept: filtering happens later.
- The next day downloads while the current one is filtered. Each day's raw parts are deleted
  once its CSV is written. Days whose CSV already exists are skipped, so a rerun resumes.
- Progress: one line per step to stdout and data/progress.log ("DAY DONE" when a day finishes).
"""

import csv
import gzip
import io
import json
import math
import shutil
import subprocess
import sys
import tarfile
import threading
import time
from datetime import date, datetime, timedelta, timezone
from multiprocessing import Pool
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
DAILY = ROOT / "data" / "daily"
LOG = ROOT / "data" / "progress.log"

REPO = "adsblol/globe_history_2026"
TAG = "v{:%Y.%m.%d}-planes-readsb-prod-0"
FIRST_DAY, LAST_DAY = date(2026, 7, 15), date(2026, 7, 28)  # UTC days to fetch

KOSH_LAT, KOSH_LON = 43.9844, -88.5570
RADIUS_MI = 70.0
EARTH_R_MI = 3958.7613
T_START = datetime(2026, 7, 15, 5, tzinfo=timezone.utc).timestamp()
T_END = datetime(2026, 7, 28, 5, tzinfo=timezone.utc).timestamp()  # exclusive

# Cheap box test before the great-circle distance (a little larger than the circle).
DLAT = math.degrees(RADIUS_MI / EARTH_R_MI) * 1.01
DLON = DLAT / math.cos(math.radians(KOSH_LAT + DLAT))

COLUMNS = [
    "icao", "registration", "type", "description", "owner_operator", "year",
    "flight", "category", "squawk",
    "time_utc", "unix_ts", "lat", "lon",
    "alt_baro_ft", "on_ground", "alt_geom_ft", "gs_kt", "track_deg", "vrate_fpm",
    "source", "stale", "new_leg", "dist_mi",
]

DL_RETRIES = 4


def log(msg):
    line = f"{datetime.now():%Y-%m-%d %H:%M:%S}  {msg}"
    print(line, flush=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def dist_mi(lat, lon):
    p1, p2 = math.radians(KOSH_LAT), math.radians(lat)
    dp, dl = p2 - p1, math.radians(lon - KOSH_LON)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R_MI * math.asin(math.sqrt(a))


def filter_trace(raw):
    """One trace_full file (bytes, usually gzipped) -> list of CSV rows inside window and radius."""
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    d = json.loads(raw)
    base = d.get("timestamp", 0.0)
    icao = d.get("icao", "")
    meta = (icao, d.get("r", ""), d.get("t", ""), d.get("desc", ""),
            d.get("ownOp", ""), d.get("year", ""))
    flight = category = squawk = ""
    rows = []
    for p in d.get("trace", ()):
        ac = p[8] if len(p) > 8 else None
        if ac:  # carry the latest callsign/category/squawk forward
            flight = (ac.get("flight") or flight).strip()
            category = ac.get("category") or category
            squawk = ac.get("squawk") or squawk
        lat, lon = p[1], p[2]
        if lat is None or lon is None:
            continue
        if abs(lat - KOSH_LAT) > DLAT or abs(lon - KOSH_LON) > DLON:
            continue
        ts = base + p[0]
        if ts < T_START or ts >= T_END:
            continue
        dm = dist_mi(lat, lon)
        if dm > RADIUS_MI:
            continue
        alt = p[3]
        on_ground = 1 if alt == "ground" else 0
        flags = p[6] or 0
        rows.append(meta + (
            flight, category, squawk,
            datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-4] + "Z",
            f"{ts:.2f}", lat, lon,
            "" if on_ground or alt is None else alt, on_ground,
            _v(p, 10), _v(p, 4), _v(p, 5), _v(p, 7),
            p[9] if len(p) > 9 and p[9] else "",
            1 if flags & 1 else 0, 1 if flags & 2 else 0,
            f"{dm:.3f}",
        ))
    return rows


def _v(p, i):
    return "" if len(p) <= i or p[i] is None else p[i]


def work(item):
    name, raw = item
    try:
        return name, filter_trace(raw), None
    except Exception as e:  # a bad file shouldn't stop the day; it's counted and logged
        return name, [], repr(e)


class Concat(io.RawIOBase):
    """Read a list of files as one stream (the split tar parts)."""

    def __init__(self, paths):
        self.paths, self.i, self.f = list(paths), 0, None

    def readable(self):
        return True

    def readinto(self, b):
        while self.i < len(self.paths):
            if self.f is None:
                self.f = open(self.paths[self.i], "rb")
            n = self.f.readinto(b)
            if n:
                return n
            self.f.close()
            self.f, self.i = None, self.i + 1
        return 0


def tar_traces(parts):
    stream = io.BufferedReader(Concat(parts), buffer_size=8 << 20)
    with tarfile.open(fileobj=stream, mode="r|") as tf:
        for m in tf:
            if m.isfile() and "trace_full_" in m.name:
                yield m.name, tf.extractfile(m).read()


def process_parts(parts, out_csv, pool):
    """Filter the tar parts into out_csv. Returns (rows, aircraft, files, errors)."""
    tmp = out_csv.with_suffix(".csv.tmp")
    n_rows = n_ac = n_files = 0
    errors = []
    # Pool.imap reads its input eagerly; cap the files in flight so RAM stays bounded.
    slots = threading.Semaphore(4000)

    def feed():
        for item in tar_traces(parts):
            slots.acquire()
            yield item

    with tmp.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(COLUMNS)
        for name, rows, err in pool.imap(work, feed(), chunksize=32):
            slots.release()
            n_files += 1
            if err:
                errors.append((name, err))
            if rows:
                w.writerows(rows)
                n_rows += len(rows)
                n_ac += 1
    tmp.replace(out_csv)
    return n_rows, n_ac, n_files, errors


def download(day):
    tag = TAG.format(day)
    dest = RAW / day.isoformat()
    for attempt in range(1, DL_RETRIES + 1):
        if dest.exists():
            shutil.rmtree(dest)
        dest.mkdir(parents=True)
        t0 = time.time()
        r = subprocess.run(["gh", "release", "download", tag, "-R", REPO, "-D", str(dest)],
                           capture_output=True, text=True)
        parts = sorted(dest.glob("*.tar.*"))
        if r.returncode == 0 and parts:
            gb = sum(p.stat().st_size for p in parts) / 1e9
            log(f"downloaded {day}  {len(parts)} parts, {gb:.2f} GB in {(time.time()-t0)/60:.1f} min")
            return parts
        log(f"download {day} failed (attempt {attempt}/{DL_RETRIES}): {r.stderr.strip()[:300]}")
        time.sleep(30 * attempt)
    raise RuntimeError(f"could not download {day}")


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    DAILY.mkdir(parents=True, exist_ok=True)
    days = [FIRST_DAY + timedelta(n) for n in range((LAST_DAY - FIRST_DAY).days + 1)]
    todo = [d for d in days if not (DAILY / f"{d}.csv").exists()]
    log(f"START  {len(days) - len(todo)}/{len(days)} days already done, {len(todo)} to go")
    if not todo:
        return

    # Download one day ahead of the filtering, in a background thread.
    results = {}

    def fetch(day):
        try:
            results[day] = download(day)
        except Exception as e:
            results[day] = e

    t_run = time.time()
    thread = threading.Thread(target=fetch, args=(todo[0],))
    log(f"downloading {todo[0]} ...")
    thread.start()
    with Pool() as pool:
        for i, day in enumerate(todo):
            thread.join()
            parts = results.pop(day)
            if isinstance(parts, Exception):
                log(f"ERROR {day}: {parts}")
                sys.exit(1)
            if i + 1 < len(todo):
                thread = threading.Thread(target=fetch, args=(todo[i + 1],))
                log(f"downloading {todo[i + 1]} ...")
                thread.start()
            log(f"filtering {day} ...")
            t0 = time.time()
            try:
                n_rows, n_ac, n_files, errors = process_parts(parts, DAILY / f"{day}.csv", pool)
            except Exception as e:
                log(f"ERROR {day} while filtering: {e!r} (raw parts kept in {parts[0].parent})")
                sys.exit(1)
            for name, err in errors[:5]:
                log(f"  bad file {name}: {err}")
            shutil.rmtree(parts[0].parent)
            done = len(days) - len(todo) + i + 1
            log(f"DAY DONE {day}  ({done}/{len(days)})  {n_rows:,} points, {n_ac:,} aircraft "
                f"of {n_files:,} traces, {len(errors)} bad files, filtered in "
                f"{(time.time()-t0)/60:.1f} min, {(time.time()-t_run)/3600:.2f} h elapsed")
    log("ALL DAYS DONE  run scripts/collate.py next")


if __name__ == "__main__":
    main()
