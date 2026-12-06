# Oshkosh AirVenture 2026

Aircraft movements around EAA AirVenture 2026 (Wittman Regional, KOSH), shown
as a 3D playback in the style of `../aerial-firefighting`.

## App

A 3D playback of the airshow flights as glowing trails over terrain with Sentinel-2 imagery
and water, with a timeline from 05:00 17 Jul to 24:00 27 Jul (Central). Vite + three.js, no
framework, adapted from `../aerial-firefighting` (trails, heads, terrain, camera rig, timeline,
background); no aircraft list or colour-by yet.

```
npm install
npm run dev
```

- World coordinates are UTM zone 16N (EPSG:32616) metres from the KOSH reference point:
  x east, z south (north is −z), y up from the KOSH field elevation (808 ft).
- Look and behaviour settings live in `src/config.js`; all UI text in `src/strings.js`
  (Lorem ipsum until real copy is supplied).
- On the dev server the in-app editor (`../carto-dev-editor`, linked) edits copy, CSS and
  settings live and saves them into those files. Nothing of it reaches a build.
  `window.__viz` is a dev-only console handle.
- Trails are split into chunks of tracks by start time; only chunks whose time range (plus
  the trail lifetime) contains the playhead are drawn.
- Terrain has two levels, each drawn as LOD tiles: a 230 km square from the 1" DEM (240 m
  mesh) and a 32 km square around KOSH from the 1/3" DEM (40 m mesh, 10 m normal / AO /
  imagery / water maps). Imagery and water are blended in the terrain shader.
- The scene is a circle of 70 mi around KOSH (`sceneRadius`). Terrain, trails and head points
  fade out over its last 10 mi (`edgeFadeDistance`, `src/edgeFade.js`); the terrain is drawn
  as transparent so the background shows through.
- Depth of field and camera motion blur (`src/fx.js`, from `../aerial-firefighting`) read the
  scene's depth; the trails have depth-only twins so the effects see them. Depth of field
  scales with camera tilt (none top-down) and autofocuses on fresh trails near the screen
  centre, else the terrain. Motion blur only runs while the camera moves.
- Lighting follows the real sun over KOSH at the playback time (`src/daylight.js`, from
  `../aerial-firefighting`): sky and sun intensity and colour come from `daylightStops` by sun
  elevation, and the sun light comes from the sun's azimuth.
- Interface accent colours are in `CONFIG` (`accentColor`, `playheadColor`, `focusColor`) and
  reach the CSS as custom properties.
- `public/data/` is written by the scripts below.

## Data

ADS-B traces from adsb.lol (`adsblol/globe_history_2026` GitHub releases, `prod`
archives), filtered to:

- **Time:** 00:00 15 Jul to 24:00 27 Jul 2026, Central (CDT), i.e. 05:00 UTC
  15 Jul to 05:00 UTC 28 Jul. This needs the UTC days 15 to 28 Jul.
- **Area:** within 70 statute miles of the KOSH reference point (43.9844, -88.5570).
- Everything else is kept (ground points, stale points, every source type).

The app then uses only flights that touch KOSH or the seaplane base (Appleton and Fond du Lac
flights only if they also fly to or from Oshkosh), from 05:00 CDT 17 Jul on.

Steps (from this folder, Python venv in `.venv` with DuckDB):

```
python -m venv .venv
.venv/Scripts/python -m pip install duckdb
.venv/Scripts/python -I scripts/fetch_and_filter.py   # ~56 GB of downloads, resumable
.venv/Scripts/python -I scripts/collate.py
.venv/Scripts/python -I scripts/filter_airshow.py
```

Then the app data, with the ArcGIS Pro Python (GDAL, scipy, Pillow, requests) for terrain,
water and imagery:

```
PY="C:/Program Files/ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe"
"$PY" scripts/prep_terrain.py
"$PY" scripts/prep_water.py
"$PY" scripts/prep_imagery.py                       # downloads Sentinel-2 scenes, cached
.venv/Scripts/python -I scripts/prep_flights.py     # needs numpy, pyproj in .venv
```

- `fetch_and_filter.py` downloads each day into `data/raw/<date>/`, streams the
  split tar without unpacking it, writes `data/daily/<date>.csv` and deletes the
  raw parts. Progress goes to `data/progress.log` (`DAY DONE` per day). A rerun
  skips days whose CSV exists.
- `collate.py` writes `data/oshkosh_2026_adsb.csv` and `.parquet`, sorted by
  `icao` then `unix_ts`, with repeated points removed.
- `filter_airshow.py` keeps only flights to or from the airshow and writes
  `data/oshkosh_2026_airshow.csv` and `.parquet`. Each aircraft's points are cut
  into flights at landings, take-offs and gaps over 20 min. A flight is kept if it
  touches an airshow site on the ground or below 1,500 ft above the site: KOSH
  within 3 mi (including Pioneer Airport), the seaplane base within 1 mi, and the
  overflow airports Appleton (KATW) and Fond du Lac (KFLD) within 3 mi. Columns
  added: `flight_id`, `flight_role` (arrival, departure, local, pass, ground),
  `site`, and `from_site` / `to_site` (where it starts and ends, if at a site).
- `prep_terrain.py` builds both terrain levels from `data/LoDetailDEM` (1") and
  `data/HiDetailDEM` (1/3"; falls back to 1" if empty): uint16 heights relative to the KOSH
  field elevation, object-space normal maps and sky-view AO maps, plus `terrain.json`. The
  detailed level blends into the wide mesh over its outer 2 km.
- `prep_water.py` rasterises the open water in `data/water.json` (OpenStreetMap; water,
  reservoir, riverbank and dock, at least 5,000 m², no wetlands) onto each level's map grid.
- `prep_imagery.py` makes a cloud-free composite of summer 2025 and 2026 Sentinel-2 scenes
  (Microsoft Planetary Computer) on each level's map grid: up to 12–16 scenes per MGRS tile,
  clouds masked per pixel, combined with a low (30th) percentile so haze the cloud mask misses
  doesn't win. Scenes are cached in `scripts/.cache/imagery`.
- `prep_flights.py` writes `public/data/flights.bin` (float32 `[x, y, z, t]` per point,
  one track per flight, tracks sorted by start time) and `meta.json` (which also carries
  `terrain.json`). Barometric altitude is corrected hourly by the median reported altitude of
  arriving aircraft at touchdown; heights are smoothed, kept at least 3 m above the terrain
  mesh (ground points sit on it), and tracks simplified (time-aware Douglas-Peucker, 6 m) to
  about half the points. Stale positions and single-point spikes are dropped.

### Columns

| column | notes |
| --- | --- |
| icao | 24-bit address; a leading `~` is a non-ICAO (e.g. TIS-B) address |
| registration, type, description, owner_operator, year | from the adsb.lol aircraft database |
| flight, category, squawk | latest value seen so far in the trace (blank until first seen) |
| time_utc, unix_ts | UTC |
| lat, lon | WGS84 |
| alt_baro_ft | barometric altitude; blank when on the ground |
| on_ground | 1 if the aircraft reported "ground" |
| alt_geom_ft, gs_kt, track_deg, vrate_fpm | geometric altitude, ground speed, track, vertical rate |
| source | `adsb_icao`, `mlat`, `tisb_icao`, `adsr_icao`, `mode_s`, `other`, ... |
| stale | 1 if readsb flagged the position as stale |
| new_leg | 1 where readsb starts a new leg |
| dist_mi | great-circle distance from KOSH, statute miles |
