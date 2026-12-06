"""
Collate the daily CSVs from fetch_and_filter.py into one file, sorted by aircraft and time.

Run (from the oshkosh folder):
  .venv/Scripts/python -I scripts/collate.py

Outputs (data/):
  oshkosh_2026_adsb.csv       all points, sorted by icao then unix_ts
  oshkosh_2026_adsb.parquet   the same, for faster testing

Points repeated across the UTC day boundary (same icao and unix_ts) are kept once.
"""

from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
DAILY = ROOT / "data" / "daily"
OUT_CSV = ROOT / "data" / "oshkosh_2026_adsb.csv"
OUT_PQ = ROOT / "data" / "oshkosh_2026_adsb.parquet"

TYPES = {
    "icao": "VARCHAR", "registration": "VARCHAR", "type": "VARCHAR", "description": "VARCHAR",
    "owner_operator": "VARCHAR", "year": "VARCHAR", "flight": "VARCHAR", "category": "VARCHAR",
    "squawk": "VARCHAR", "time_utc": "VARCHAR", "unix_ts": "DOUBLE", "lat": "DOUBLE",
    "lon": "DOUBLE", "alt_baro_ft": "DOUBLE", "on_ground": "TINYINT", "alt_geom_ft": "DOUBLE",
    "gs_kt": "DOUBLE", "track_deg": "DOUBLE", "vrate_fpm": "DOUBLE", "source": "VARCHAR",
    "stale": "TINYINT", "new_leg": "TINYINT", "dist_mi": "DOUBLE",
}


def main():
    files = sorted(DAILY.glob("*.csv"))
    print(f"{len(files)} daily files")
    con = duckdb.connect()
    con.execute(f"SET temp_directory='{(ROOT / 'data' / 'duckdb_tmp').as_posix()}'")
    glob = (DAILY / "*.csv").as_posix()
    cols = ", ".join(f"'{k}': '{v}'" for k, v in TYPES.items())
    con.execute(f"""
        CREATE TABLE pts AS
        SELECT * FROM read_csv('{glob}', header=true, columns={{{cols}}})
        QUALIFY row_number() OVER (PARTITION BY icao, unix_ts) = 1
        ORDER BY icao, unix_ts
    """)
    con.execute(f"COPY pts TO '{OUT_PQ.as_posix()}' (FORMAT parquet, COMPRESSION zstd)")
    con.execute(f"COPY pts TO '{OUT_CSV.as_posix()}' (FORMAT csv, HEADER)")

    n, ac, t0, t1 = con.execute(
        "SELECT count(*), count(DISTINCT icao), min(time_utc), max(time_utc) FROM pts").fetchone()
    print(f"\n{n:,} points, {ac:,} aircraft, {t0} to {t1}")
    print(f"CSV     {OUT_CSV.stat().st_size / 1e9:.2f} GB  {OUT_CSV}")
    print(f"Parquet {OUT_PQ.stat().st_size / 1e9:.2f} GB  {OUT_PQ}\n")
    print("Points per Central day (on ground / airborne):")
    for day, total, gnd, acs in con.execute("""
        SELECT strftime(to_timestamp(unix_ts) AT TIME ZONE 'America/Chicago', '%Y-%m-%d') d,
               count(*), sum(on_ground), count(DISTINCT icao)
        FROM pts GROUP BY d ORDER BY d""").fetchall():
        print(f"  {day}  {total:>12,}  ({gnd:,} / {total - gnd:,})  {acs:,} aircraft")


if __name__ == "__main__":
    main()
