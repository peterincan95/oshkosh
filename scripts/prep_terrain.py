"""
Build the two-level terrain from the USGS 3DEP tiles (adapted from aerial-firefighting).

Run with the ArcGIS Pro Python (it has GDAL, numpy, scipy and Pillow), from the oshkosh folder:
  "C:/Program Files/ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe" scripts/prep_terrain.py

Inputs  (data/):
  LoDetailDEM/*.tif   1" (~30 m) DEM tiles, NAD83 lon/lat, metres
  HiDetailDEM/*.tif   1/3" (~10 m) DEM tiles for the area around KOSH. If the folder is empty
                      the narrow level is built from the 1" tiles instead (with a warning)

Outputs (public/data/):
  terrain_{wide,narrow}.bin          uint16 heights (value * scale + offset = metres above the
                                     KOSH field elevation), row 0 = north
  terrain_{wide,narrow}_normal.webp  object-space normal map, same grid
  terrain_{wide,narrow}_ao.png       sky-view factor (ambient occlusion), same grid
  terrain.json                       grids, extents and encodings (merged into meta.json)
  scripts/.cache/heights_*.npy       full-resolution heights, for prep_flights.py

Both boxes are squares centred on KOSH, the app's origin, in UTM zone 16N (EPSG:32616):
  wide    covers the whole 70-mile data radius at WIDE_PX, mesh every WIDE_MESH_PX-th sample
  narrow  NARROW_HALF around the airport at NARROW_PX: the detailed terrain

Grids are node-registered: sample (row i, col j) sits exactly at x0 + j * px, y1 - i * px.
The narrow box is snapped outward to whole wide mesh cells, so its border lies on wide mesh
edges and the two meshes stitch without cracks: the outermost narrow heights follow the wide
mesh surface exactly and blend into the detailed data over BLEND_DISTANCE metres.

World space used by the app: origin at KOSH, +x east, +y up (from the field elevation), -z north.
"""

import json
from pathlib import Path

import numpy as np
from osgeo import gdal
from PIL import Image
from pyproj import Transformer
from scipy.ndimage import map_coordinates

gdal.UseExceptions()

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "public" / "data"
TMP = ROOT / "scripts" / ".cache"

CRS = "EPSG:32616"
KOSH_LAT, KOSH_LON = 43.9844, -88.5570
FIELD_ELEV_M = 808 * 0.3048       # heights are stored relative to this
LAKE_LEVEL_M = 176.0              # Lake Michigan surface, fills any DEM nodata

MESH_CELL = 240.0          # m — wide mesh cell; both boxes snap to multiples of this
WIDE_HALF = 115200.0       # m — half side of the wide box (the data radius is 112.7 km)
WIDE_PX = 80.0             # m — wide heightmap / map sample spacing
WIDE_MESH_PX = 3           # wide mesh uses every 3rd sample (240 m)
NARROW_HALF = 16000.0      # m — half side of the detailed box around KOSH (snapped outward)
NARROW_PX = 10.0           # m — narrow heightmap / map sample spacing
NARROW_MESH_PX = 4         # narrow mesh uses every 4th sample (40 m), 6 per wide cell
BLEND_DISTANCE = 2000.0    # m — narrow heights fade from the wide surface to detailed data

HEIGHT_SCALE = 0.05        # m per uint16 step
SKY_DIRECTIONS = 16
SKY_STEPS = 24
WEBP_QUALITY = 90


def warp(tiles, bounds, px, name):
    """Mosaic + reproject + clip + resample to a node-registered grid (heights in metres)."""
    x0, y0, x1, y1 = bounds
    cols = int(round((x1 - x0) / px)) + 1
    rows = int(round((y1 - y0) / px)) + 1
    TMP.mkdir(parents=True, exist_ok=True)
    vrt = gdal.BuildVRT(str(TMP / f"{name}.vrt"), [str(t) for t in tiles])
    ds = gdal.Warp(
        "", vrt, format="MEM", dstSRS=CRS,
        outputBounds=(x0 - px / 2, y0 - px / 2, x1 + px / 2, y1 + px / 2),
        width=cols, height=rows, resampleAlg="average",
        srcNodata=-999999, dstNodata=-999999, outputType=gdal.GDT_Float32,
        multithread=True, warpMemoryLimit=2048,
    )
    a = ds.GetRasterBand(1).ReadAsArray().astype(np.float32)
    vrt = ds = None
    nodata = a <= -1000
    print(f"{name}: {cols}x{rows} @ {px:g} m, nodata {nodata.mean() * 100:.1f}%, "
          f"range {a[~nodata].min():.0f}..{a[~nodata].max():.0f} m")
    a[nodata] = LAKE_LEVEL_M
    return a


def normal_map(h, px):
    dhdx = np.gradient(h, px, axis=1)           # +x = east = +col
    dhdz = np.gradient(h, px, axis=0)           # +z = south = +row
    n = np.stack([-dhdx, np.ones_like(h), -dhdz], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return np.clip((n * 0.5 + 0.5) * 255 + 0.5, 0, 255).astype(np.uint8)


def sky_view_factor(h, px, max_dist):
    """Fraction of sky visible from each sample, from horizon angles in SKY_DIRECTIONS azimuths."""
    max_off = int(np.ceil(max_dist / px))
    hp = np.pad(h, max_off, mode="edge")
    rows, cols = h.shape
    total = np.zeros_like(h)
    dists = np.geomspace(px, max_dist, SKY_STEPS)
    for k in range(SKY_DIRECTIONS):
        a = 2 * np.pi * k / SKY_DIRECTIONS
        tan_max = np.zeros_like(h)
        seen = set()
        for r in dists:
            dc = int(round(r * np.cos(a) / px))
            dr = int(round(r * np.sin(a) / px))
            if (dc, dr) in seen or (dc, dr) == (0, 0):
                continue
            seen.add((dc, dr))
            dist = np.hypot(dc, dr) * px
            shifted = hp[max_off + dr:max_off + dr + rows, max_off + dc:max_off + dc + cols]
            np.maximum(tan_max, (shifted - h) / dist, out=tan_max)
        total += 1 - tan_max / np.sqrt(1 + tan_max * tan_max)
    return total / SKY_DIRECTIONS


def save_webp(rgb, path):
    """Lossy WebP through GDAL (ArcGIS Pro's Pillow is built without WebP)."""
    rows, cols, bands = rgb.shape
    mem = gdal.GetDriverByName("MEM").Create("", cols, rows, bands, gdal.GDT_Byte)
    for b in range(bands):
        mem.GetRasterBand(b + 1).WriteArray(rgb[:, :, b])
    gdal.GetDriverByName("WEBP").CreateCopy(str(path), mem, options=[f"QUALITY={WEBP_QUALITY}"])
    mem = None
    Path(str(path) + ".aux.xml").unlink(missing_ok=True)


def write_level(name, h, px, mesh_px, sky_dist):
    # Heights ship at mesh resolution only (every mesh_px-th sample); the normal and AO maps
    # carry the full-resolution detail. h is metres above the KOSH field elevation.
    offset = float(np.floor(h.min()))
    hm = h[::mesh_px, ::mesh_px]
    q = np.clip(np.round((hm - offset) / HEIGHT_SCALE), 0, 65535).astype("<u2")
    q.tofile(OUT / f"terrain_{name}.bin")
    np.save(TMP / f"heights_{name}.npy", h)
    save_webp(normal_map(h, px), OUT / f"terrain_{name}_normal.webp")
    ao = sky_view_factor(h, px, sky_dist)
    Image.fromarray(np.clip(ao * 255 + 0.5, 0, 255).astype(np.uint8), mode="L").save(
        OUT / f"terrain_{name}_ao.png", optimize=True)
    print(f"  wrote terrain_{name}.* (sky view mean {ao.mean():.3f})")
    return {
        "file": f"terrain_{name}.bin",
        "normalMap": f"terrain_{name}_normal.webp",
        "aoMap": f"terrain_{name}_ao.png",
        "cols": int(hm.shape[1]), "rows": int(hm.shape[0]),       # height grid (mesh nodes)
        "mapCols": int(h.shape[1]), "mapRows": int(h.shape[0]),   # normal / AO maps
        "meshStep": mesh_px,
        "scale": HEIGHT_SCALE, "offset": offset,
        "minElevation": float(h.min()), "maxElevation": float(h.max()),
    }


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    cx, cy = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform(KOSH_LON, KOSH_LAT)
    wide = (cx - WIDE_HALF, cy - WIDE_HALF, cx + WIDE_HALF, cy + WIDE_HALF)
    nh = np.ceil(NARROW_HALF / MESH_CELL) * MESH_CELL
    narrow = (cx - nh, cy - nh, cx + nh, cy + nh)
    print(f"wide   {wide[2] - wide[0]:.0f} m square, narrow {narrow[2] - narrow[0]:.0f} m square")

    lo_tiles = sorted((DATA / "LoDetailDEM").glob("*.tif"))
    hi_tiles = sorted((DATA / "HiDetailDEM").glob("*.tif"))

    # ---- Wide level (1" data) ----
    hw = warp(lo_tiles, wide, WIDE_PX, "wide") - FIELD_ELEV_M
    wide_meta = write_level("wide", hw, WIDE_PX, WIDE_MESH_PX, sky_dist=4000.0)

    # ---- Narrow level (1/3" data), blended into the wide mesh surface at its border ----
    if not hi_tiles:
        print("WARNING: data/HiDetailDEM has no .tif files; narrow level uses the 1\" tiles")
    hn = warp(hi_tiles or lo_tiles, narrow, NARROW_PX, "narrow") - FIELD_ELEV_M
    rows, cols = hn.shape
    xs = narrow[0] + np.arange(cols) * NARROW_PX
    ys = narrow[3] - np.arange(rows) * NARROW_PX
    # The wide mesh surface: wide samples at mesh nodes, bilinear between them. On the
    # narrow border this is exactly the straight edge the wide mesh draws.
    coarse = hw[::WIDE_MESH_PX, ::WIDE_MESH_PX]
    step = WIDE_PX * WIDE_MESH_PX
    gc = (xs - wide[0]) / step
    gr = (wide[3] - ys) / step
    GR, GC = np.meshgrid(gr, gc, indexing="ij")
    surface = map_coordinates(coarse, [GR, GC], order=1, mode="nearest").astype(np.float32)
    edge = np.minimum.outer(np.minimum(ys - narrow[1], narrow[3] - ys),
                            np.minimum(xs - narrow[0], narrow[2] - xs))
    t = np.clip(edge / BLEND_DISTANCE, 0, 1)
    w = (t * t * (3 - 2 * t)).astype(np.float32)
    hn = surface + (hn - surface) * w
    narrow_meta = write_level("narrow", hn, NARROW_PX, NARROW_MESH_PX, sky_dist=1000.0)

    def world_box(b):
        # world x = E - cx, world z = -(N - cy); report as min/max
        return {"xMin": b[0] - cx, "xMax": b[2] - cx, "zMin": -(b[3] - cy), "zMax": -(b[1] - cy)}

    meta = {
        "crs": CRS,
        "origin": {"easting": cx, "northing": cy, "elevation": FIELD_ELEV_M},
        "meshCell": MESH_CELL,
        "detailed": bool(hi_tiles),
        "wide": {**wide_meta, "px": WIDE_PX * WIDE_MESH_PX,
                 "bounds": dict(zip(("x0", "y0", "x1", "y1"), map(float, wide))), **world_box(wide)},
        "narrow": {**narrow_meta, "px": NARROW_PX * NARROW_MESH_PX,
                   "bounds": dict(zip(("x0", "y0", "x1", "y1"), map(float, narrow))), **world_box(narrow)},
    }
    (OUT / "terrain.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print("terrain.json written")


if __name__ == "__main__":
    main()
