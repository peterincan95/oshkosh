"""
Keep only the flights that fly to or from the airshow, dropping overflights and local traffic
at other airports.

Run (from the oshkosh folder), after collate.py:
  .venv/Scripts/python -I scripts/filter_airshow.py

Input:   data/oshkosh_2026_adsb.parquet
Outputs: data/oshkosh_2026_airshow.csv and .parquet: the same columns plus
  flight_id    "<icao>_<n>": one continuous stretch of one aircraft (see below)
  flight_role  arrival | departure | local (both) | pass (low pass / go-around) | ground
  site         the airshow site the flight touched (first of KOSH, SEAPLANE, KATW, KFLD)
  from_site    site at the flight's first point, if it starts at one (else blank)
  to_site      site at the flight's last point, if it ends at one (else blank)

Flights: each aircraft's points, in time order, are split where reports stop for more than
MAX_GAP seconds and where it lands or takes off. On-ground runs shorter than MIN_GROUND
seconds don't count as a landing (on_ground flickers during the roll-out).

A flight belongs to the airshow if any of its points is "at" a site in SITES: within the
site's radius and either on the ground or below the site elevation + LOW_AGL (barometric
altitude, falling back to geometric). Arrivals end at a site, departures start at one.
OTHER_SITES are only counted, so we can see what including them would add.
"""

from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "oshkosh_2026_adsb.parquet"
OUT_CSV = ROOT / "data" / "oshkosh_2026_airshow.csv"
OUT_PQ = ROOT / "data" / "oshkosh_2026_airshow.parquet"

MAX_GAP = 1200      # s
MIN_GROUND = 30     # s
LOW_AGL = 1500      # ft

# name: (lat, lon, radius_mi, elevation_ft)
SITES = {
    "KOSH": (43.9844, -88.5570, 3.0, 808),       # Wittman Regional, incl. Pioneer Airport
    "SEAPLANE": (43.9455, -88.4950, 1.0, 747),   # Vette/Blust Seaplane Base, Lake Winnebago
    "KATW": (44.2581, -88.5191, 3.0, 918),       # Appleton
    "KFLD": (43.7695, -88.4884, 3.0, 808),       # Fond du Lac
}
OTHER_SITES = {}  # sites only counted, not kept: move entries here to see what they add


def at_site_sql(name, site):
    lat, lon, r, elev = site
    d = (f"2*3958.7613*asin(sqrt(pow(sin(radians(lat-{lat})/2),2) + "
         f"cos(radians({lat}))*cos(radians(lat))*pow(sin(radians(lon-({lon}))/2),2)))")
    return (f"({d} <= {r} AND (on_ground = 1 OR "
            f"coalesce(alt_baro_ft, alt_geom_ft) < {elev + LOW_AGL})) AS at_{name}")


def main():
    con = duckdb.connect()
    con.execute(f"SET temp_directory='{(ROOT / 'data' / 'duckdb_tmp').as_posix()}'")
    all_sites = {**SITES, **OTHER_SITES}
    at_cols = ",\n    ".join(at_site_sql(k, v) for k, v in all_sites.items())

    con.execute(f"""
    CREATE TABLE pts AS
    WITH a AS (
      SELECT *, {at_cols},
        CASE WHEN on_ground IS DISTINCT FROM lag(on_ground) OVER w THEN 1 ELSE 0 END AS gchange
      FROM read_parquet('{SRC.as_posix()}')
      WINDOW w AS (PARTITION BY icao ORDER BY unix_ts)
    ),
    b AS (SELECT *, sum(gchange) OVER (PARTITION BY icao ORDER BY unix_ts) AS grun FROM a),
    c AS (
      SELECT *,  -- short ground runs are flicker, not a landing
        on_ground = 1 AND max(unix_ts) OVER r - min(unix_ts) OVER r >= {MIN_GROUND} AS eff_ground
      FROM b WINDOW r AS (PARTITION BY icao, grun)
    ),
    d AS (
      SELECT *,
        CASE WHEN lag(unix_ts) OVER w IS NULL
               OR unix_ts - lag(unix_ts) OVER w > {MAX_GAP}
               OR eff_ground <> lag(eff_ground) OVER w THEN 1 ELSE 0 END AS newseg
      FROM c WINDOW w AS (PARTITION BY icao ORDER BY unix_ts)
    )
    SELECT * EXCLUDE (gchange, grun, newseg),
      icao || '_' || sum(newseg) OVER (PARTITION BY icao ORDER BY unix_ts) AS flight_id
    FROM d
    """)

    site_names = list(all_sites)
    any_main = " OR ".join(f"at_{k}" for k in SITES)
    which = "CASE " + " ".join(f"WHEN at_{k} THEN '{k}'" for k in SITES) + " ELSE '' END"
    con.execute(f"""
    CREATE TABLE flights AS
    SELECT flight_id,
      bool_and(eff_ground) AS ground,
      {", ".join(f"bool_or(at_{k}) AS {k}" for k in site_names)},
      arg_min(coalesce({any_main}, false), unix_ts) AS starts_at,  -- coalesce: arg_* skip NULLs
      arg_max(coalesce({any_main}, false), unix_ts) AS ends_at,
      nullif(arg_min({which}, unix_ts), '') AS from_site,
      nullif(arg_max({which}, unix_ts), '') AS to_site,
      count(*) AS n
    FROM pts GROUP BY flight_id
    """)

    main_any = " OR ".join(SITES)
    tot_f, tot_p = con.execute("SELECT count(*), sum(n) FROM flights").fetchone()
    keep_f, keep_p, keep_ac = con.execute(f"""
        SELECT count(*), sum(n), count(DISTINCT split_part(flight_id, '_', 1))
        FROM flights WHERE {main_any}""").fetchone()
    print(f"{tot_f:,} flights / {tot_p:,} points in total")
    print(f"kept {keep_f:,} flights, {keep_p:,} points, {keep_ac:,} aircraft "
          f"({keep_p / tot_p:.0%} of points)")
    for k in OTHER_SITES:
        f, p = con.execute(f"SELECT count(*), sum(n) FROM flights WHERE {k} AND NOT ({main_any})"
                           ).fetchone()
        print(f"  not included: {f:,} flights / {p or 0:,} points touch {k} but no airshow site")
    not_other = "".join(f" AND NOT {k}" for k in OTHER_SITES)
    f, p = con.execute(f"SELECT count(*), sum(n) FROM flights WHERE NOT ({main_any}){not_other}"
                       ).fetchone()
    print(f"  dropped as overflights / other: {f:,} flights / {p:,} points")

    site_case = " ".join(f"WHEN f.{k} THEN '{k}'" for k in SITES)
    cols = [d[0] for d in con.execute("SELECT * FROM read_parquet(?) LIMIT 0", [SRC.as_posix()]
                                   ).description]
    con.execute(f"""
    CREATE TABLE out AS
    SELECT {", ".join("p." + c for c in cols)}, p.flight_id,
      CASE WHEN f.ground THEN 'ground'
           WHEN f.starts_at AND f.ends_at THEN 'local'
           WHEN f.ends_at THEN 'arrival'
           WHEN f.starts_at THEN 'departure'
           ELSE 'pass' END AS flight_role,
      CASE {site_case} END AS site,
      f.from_site, f.to_site
    FROM pts p JOIN flights f USING (flight_id)
    WHERE {" OR ".join("f." + k for k in SITES)}
    ORDER BY p.icao, p.unix_ts
    """)
    con.execute(f"COPY out TO '{OUT_PQ.as_posix()}' (FORMAT parquet, COMPRESSION zstd)")
    con.execute(f"COPY out TO '{OUT_CSV.as_posix()}' (FORMAT csv, HEADER)")

    print("\nflights by role and site:")
    for row in con.execute("""SELECT flight_role, site, count(DISTINCT flight_id), count(*)
                              FROM out GROUP BY ALL ORDER BY 1, 2""").fetchall():
        print(f"  {row[0]:<10} {row[1]:<9} {row[2]:>7,} flights {row[3]:>11,} points")
    print(f"\nCSV     {OUT_CSV.stat().st_size / 1e9:.2f} GB  {OUT_CSV}")
    print(f"Parquet {OUT_PQ.stat().st_size / 1e9:.2f} GB  {OUT_PQ}")


if __name__ == "__main__":
    main()
