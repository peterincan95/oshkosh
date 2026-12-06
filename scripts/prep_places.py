"""
Map labels: city names (two tiers, like aerial-firefighting) and the Wittman airport marker.

Run after prep_terrain.py, with the ArcGIS Pro Python:
  "C:/Program Files/ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe" scripts/prep_places.py

Input (data/, downloaded on the first run if missing):
  incorporated_places.json   Census 2020 incorporated places in Wisconsin (TIGERweb, layer 26):
                             name, population (POP100) and internal point (INTPTLAT / INTPTLON)

Writes candidates for two label tiers; the app shows the first N of each (CONFIG counts):
  major   the most populous places in the scene
  minor   the most populous places within MINOR_RADIUS of KOSH, not already major

Output (public/data/):
  places.json     { major: [...], minor: [...] }, each [{name, x, z}]
  airports.json   [{ident, name, x, z, elevation}] — the airport marker and label
World space: metres from the KOSH reference point, +x east, -z north.
"""

import json
from pathlib import Path

import requests
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "public" / "data"
SRC = DATA / "incorporated_places.json"
URL = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Census2020/MapServer/26/query"

SCENE_RADIUS = 112654         # m (CONFIG.sceneRadius)
LABEL_RADIUS = SCENE_RADIUS - 16093   # labels only where the ground is fully shown (before the edge fade)
MAJOR_CANDIDATES = 10
MINOR_RADIUS = 45000          # m from KOSH
MINOR_CANDIDATES = 16

# Wittman Regional Airport (FAA airport data); the label text is data, not app copy
AIRPORTS = [{"ident": "KOSH", "name": "Wittman Regional Airport", "lat": 43.98440, "lon": -88.55700,
             "elevation": 0.0}]


def download():
    feats, offset = [], 0
    while True:
        r = requests.get(URL, params={
            "where": "STATE='55'", "outFields": "NAME,BASENAME,POP100,INTPTLAT,INTPTLON",
            "returnGeometry": "false", "f": "json", "resultOffset": offset, "resultRecordCount": 1000,
            "orderByFields": "OBJECTID"}, timeout=60)
        r.raise_for_status()
        d = r.json()
        feats += d["features"]
        if not d.get("exceededTransferLimit"):
            break
        offset += len(d["features"])
    SRC.write_text(json.dumps({"features": feats}), encoding="utf-8")
    print(f"downloaded {len(feats)} places")


def main():
    if not SRC.exists():
        download()
    terrain = json.loads((OUT / "terrain.json").read_text(encoding="utf-8"))
    cx, cy = terrain["origin"]["easting"], terrain["origin"]["northing"]
    from_ll = Transformer.from_crs("EPSG:4326", terrain["crs"], always_xy=True)

    def world(lon, lat):
        e, n = from_ll.transform(lon, lat)
        return round(e - cx, 1), round(-(n - cy), 1)

    places = []
    for f in json.loads(SRC.read_text(encoding="utf-8"))["features"]:
        a = f["attributes"]
        x, z = world(float(a["INTPTLON"]), float(a["INTPTLAT"]))
        d = (x * x + z * z) ** 0.5
        if d > LABEL_RADIUS:
            continue
        places.append({"name": a["BASENAME"], "x": x, "z": z, "pop": a["POP100"] or 0, "dist": d})
    places.sort(key=lambda p: -p["pop"])
    major = places[:MAJOR_CANDIDATES]
    taken = {p["name"] for p in major}
    minor = [p for p in places if p["name"] not in taken and p["dist"] <= MINOR_RADIUS][:MINOR_CANDIDATES]

    strip = lambda rows: [{"name": r["name"], "x": r["x"], "z": r["z"]} for r in rows]
    out = {"major": strip(major), "minor": strip(minor)}
    (OUT / "places.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    for tier, rows in out.items():
        print(f"{tier}: {', '.join(r['name'] for r in rows)}")

    airports = []
    for a in AIRPORTS:
        x, z = world(a["lon"], a["lat"])
        airports.append({"ident": a["ident"], "name": a["name"], "x": x, "z": z, "elevation": a["elevation"]})
    (OUT / "airports.json").write_text(json.dumps(airports, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
