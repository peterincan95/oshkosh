"""
Water mask for both terrain levels, so the terrain shader can colour and light lakes and rivers
on their own (same treatment as aerial-firefighting).

Run after prep_terrain.py, with the ArcGIS Pro Python, from the oshkosh folder:
  "C:/Program Files/ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe" scripts/prep_water.py

Input (data/):
  water.json   OpenStreetMap water polygons, Esri JSON in WGS84, with an fclass. Only open water
               is kept (KEEP_CLASSES, so no wetlands), and only pieces of at least MIN_AREA, so
               ponds don't speckle the terrain

The polygons are simplified to a fraction of a texel and rasterised on the same
node-registered grid as each level's normal / AO maps (so the shader reads them with the same
uv), SUPERSAMPLE x finer and averaged down for smooth shorelines. The app only loads the two
small PNGs, so the polygon detail costs nothing at run time.

Outputs (public/data/):
  water_wide.png, water_narrow.png   8-bit coverage (255 = water)
  terrain.json / meta.json           gain a "water" file name per level
"""

import json
from pathlib import Path

import numpy as np
from osgeo import gdal, ogr, osr

gdal.UseExceptions()
ogr.UseExceptions()

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "public" / "data"
EPSG = 32616
SUPERSAMPLE = 3
KEEP_CLASSES = {"water", "reservoir", "riverbank", "dock"}
MIN_AREA = 5000             # m²
SIMPLIFY = 3.0              # m — well under the finest texel (10 m)


def load_water():
    """Open water polygons in the terrain CRS, as an in-memory GDAL vector dataset."""
    src = ogr.Open(str(DATA / "water.json"))
    layer = src.GetLayer()
    utm = osr.SpatialReference()
    utm.ImportFromEPSG(EPSG)
    utm.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    wgs = osr.SpatialReference()
    wgs.ImportFromEPSG(4326)
    wgs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    to_utm = osr.CoordinateTransformation(wgs, utm)

    out = gdal.GetDriverByName("MEM").Create("", 0, 0, 0, gdal.GDT_Unknown)
    dst = out.CreateLayer("water", utm, ogr.wkbMultiPolygon)
    kept = small = 0
    for f in layer:
        if f.GetField("fclass") not in KEEP_CLASSES:
            continue
        g = f.GetGeometryRef().Clone()
        g.Transform(to_utm)
        g = g.MakeValid()
        if g.GetArea() < MIN_AREA:
            small += 1
            continue
        g = g.SimplifyPreserveTopology(SIMPLIFY)
        nf = ogr.Feature(dst.GetLayerDefn())
        nf.SetGeometry(g)
        dst.CreateFeature(nf)
        kept += 1
    print(f"water: {kept} polygons kept, {small} smaller than {MIN_AREA} m2 left out")
    return out


def rasterise(vector, level):
    b = level["bounds"]
    cols, rows = level["mapCols"], level["mapRows"]
    px = (b["x1"] - b["x0"]) / (cols - 1)
    py = (b["y1"] - b["y0"]) / (rows - 1)
    s = SUPERSAMPLE
    ds = gdal.GetDriverByName("MEM").Create("", cols * s, rows * s, 1, gdal.GDT_Byte)
    # node-registered map grid: texel centres on the grid nodes
    ds.SetGeoTransform((b["x0"] - px / 2, px / s, 0, b["y1"] + py / 2, 0, -py / s))
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(EPSG)
    ds.SetProjection(srs.ExportToWkt())
    gdal.Rasterize(ds, vector, burnValues=[1])
    hi = ds.GetRasterBand(1).ReadAsArray().astype(np.float32)
    lo = hi.reshape(rows, s, cols, s).mean(axis=(1, 3))
    return np.round(lo * 255).astype(np.uint8)


def save_png(arr, path):
    rows, cols = arr.shape
    mem = gdal.GetDriverByName("MEM").Create("", cols, rows, 1, gdal.GDT_Byte)
    mem.GetRasterBand(1).WriteArray(arr)
    gdal.GetDriverByName("PNG").CreateCopy(str(path), mem, options=["ZLEVEL=9"])
    Path(str(path) + ".aux.xml").unlink(missing_ok=True)


def main():
    terrain = json.loads((OUT / "terrain.json").read_text(encoding="utf-8"))
    vector = load_water()
    for name in ("wide", "narrow"):
        mask = rasterise(vector, terrain[name])
        file = f"water_{name}.png"
        save_png(mask, OUT / file)
        terrain[name]["water"] = file
        print(f"{name}: {mask.shape[1]}x{mask.shape[0]}, {np.mean(mask) / 2.55:.1f}% water")
    vector = None

    (OUT / "terrain.json").write_text(json.dumps(terrain, indent=2), encoding="utf-8")
    meta_path = OUT / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        meta["terrain"] = terrain
        meta_path.write_text(json.dumps(meta, separators=(",", ":")), encoding="utf-8")
    print("terrain.json / meta.json updated")


if __name__ == "__main__":
    main()
