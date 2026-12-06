"""
Wittman airport footprint: a signed-distance texture for the terrain shader, which uses it to
outline the airport and to show the imagery brighter inside it.

Run after prep_terrain.py, with the ArcGIS Pro Python:
  "C:/Program Files/ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe" scripts/prep_footprint.py

Input (data/):
  AirportFootprint/main_gis_osm_transport_a_free.shp   OpenStreetMap transport areas (WGS84);
                                                        the feature named NAME below is used
Output (public/data/):
  footprint.png   8-bit greyscale over the footprint's bounding box (plus MARGIN), CELL m per
                  pixel, north up: value 128 + d / RANGE * 127, d = metres to the polygon edge,
                  negative inside, clamped to ±RANGE. Linear filtering of a distance field keeps
                  the edge exact between texels, so the outline stays sharp close up.
  terrain.json / meta.json   gain "footprint": { file, xMin, xMax, zMin, zMax, range }
World space: metres from the KOSH reference point, +x east, -z north.
"""

import json
from pathlib import Path

import numpy as np
import shapely
from osgeo import ogr
from PIL import Image
from pyproj import Transformer
from shapely import wkb
from shapely.ops import transform

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "AirportFootprint" / "main_gis_osm_transport_a_free.shp"
OUT = ROOT / "public" / "data"

NAME = "Wittman Regional Airport"
CELL = 5.0          # m per texel
RANGE = 120.0       # m — distances beyond this are clamped
MARGIN = 2 * RANGE  # m around the bounding box


def main():
    ogr.UseExceptions()
    terrain = json.loads((OUT / "terrain.json").read_text(encoding="utf-8"))
    cx, cy = terrain["origin"]["easting"], terrain["origin"]["northing"]
    to_utm = Transformer.from_crs("EPSG:4326", terrain["crs"], always_xy=True)

    ds = ogr.Open(str(SRC))         # keep the data source alive while its layer is read
    layer = ds.GetLayer()
    geom = None
    for f in layer:
        if f.GetField("name") == NAME:
            geom = wkb.loads(bytes(f.GetGeometryRef().ExportToWkb()))
    if geom is None:
        raise SystemExit(f"no feature named {NAME!r} in {SRC}")
    # To world x / z (z = south)
    poly = transform(lambda lon, lat: (lambda e, n: (e - cx, -(n - cy)))(*to_utm.transform(lon, lat)), geom)
    poly = shapely.make_valid(poly)

    x0, z0, x1, z1 = poly.bounds
    x0, z0, x1, z1 = x0 - MARGIN, z0 - MARGIN, x1 + MARGIN, z1 + MARGIN
    cols = int(np.ceil((x1 - x0) / CELL))
    rows = int(np.ceil((z1 - z0) / CELL))
    x1, z1 = x0 + cols * CELL, z0 + rows * CELL
    # Texel centres; row 0 = smallest z (north), like the other maps
    xs = x0 + (np.arange(cols) + 0.5) * CELL
    zs = z0 + (np.arange(rows) + 0.5) * CELL
    gx, gz = np.meshgrid(xs, zs)
    pts = shapely.points(gx.ravel(), gz.ravel())
    d = shapely.distance(poly.boundary, pts)
    inside = shapely.contains_xy(poly, gx.ravel(), gz.ravel())
    d = np.where(inside, -d, d).reshape(rows, cols)
    img = np.clip(np.round(128 + np.clip(d, -RANGE, RANGE) / RANGE * 127), 0, 255).astype(np.uint8)
    Image.fromarray(img, "L").save(OUT / "footprint.png", optimize=True)

    info = {"file": "footprint.png", "xMin": round(x0, 1), "xMax": round(x1, 1),
            "zMin": round(z0, 1), "zMax": round(z1, 1), "range": RANGE}
    terrain["footprint"] = info
    (OUT / "terrain.json").write_text(json.dumps(terrain, indent=2), encoding="utf-8")
    meta_path = OUT / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        meta["terrain"] = terrain
        meta_path.write_text(json.dumps(meta, separators=(",", ":")), encoding="utf-8")
    print(f"footprint.png {cols}x{rows} ({(OUT / 'footprint.png').stat().st_size / 1e3:.0f} kB), "
          f"area {poly.area / 1e6:.2f} km², {len(poly.exterior.coords) if poly.geom_type == 'Polygon' else '?'} vertices")


if __name__ == "__main__":
    main()
