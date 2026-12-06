"""
Cloud-free summer Sentinel-2 true-colour imagery for both terrain levels (from aerial-firefighting).

Run after prep_terrain.py, from the oshkosh folder, with the ArcGIS Pro Python (GDAL + requests):
  "C:/Program Files/ArcGIS/Pro/bin/Python/envs/arcgispro-py3/python.exe" scripts/prep_imagery.py

Source: Sentinel-2 Level-2A on Microsoft Planetary Computer (free, anonymous; asset URLs are
signed with a short-lived token from its public SAS endpoint). For every MGRS tile touching a
level, the clearest scenes in DATE_RANGES (two summers) are read through GDAL (/vsicurl/,
overviews for the coarse wide level), reprojected to EPSG:32616 on the same node-registered grid
as the terrain maps, masked with the scene classification layer (clouds, cloud shadow,
saturated, no data), and combined per pixel.

The combination is a low percentile (PERCENTILE), not the median: haze and thin cloud that the
classification misses only ever brighten a pixel, so the darker observations are the clear
ones. With few scenes per tile a hazy scene could win outright, and neighbouring tiles drawn
from different dates left seams along the MGRS tile edges, so many scenes are used
(SCENES_PER_TILE, up to MAX_CLOUD % cloud each). Anything no scene saw is filled with the
median colour of the water the scenes did see.

Outputs (public/data/):
  imagery_wide.webp, imagery_narrow.webp   8-bit true colour ("visual" TCI product)
  terrain.json / meta.json                 gain an "imagery" entry per level
"""

import functools
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import requests
from osgeo import gdal

gdal.UseExceptions()
print = functools.partial(print, flush=True)
for k, v in {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif",
    "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
    "GDAL_HTTP_MULTIPLEX": "YES",
    "GDAL_HTTP_MAX_RETRY": "5",
    "GDAL_HTTP_RETRY_DELAY": "2",
    "VSI_CACHE": "TRUE",
}.items():
    gdal.SetConfigOption(k, v)

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data"
CACHE = ROOT / "scripts" / ".cache" / "imagery"

CRS = "EPSG:32616"
STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
SAS = "https://planetarycomputer.microsoft.com/api/sas/v1/token/sentinel-2-l2a"
DATE_RANGES = ["2026-06-01T00:00:00Z/2026-08-31T23:59:59Z",   # the summer of the airshow
               "2025-06-01T00:00:00Z/2025-08-31T23:59:59Z"]   # and the one before
MAX_CLOUD = 30            # % per scene (clouds are masked per pixel)
SCENES_PER_TILE = {"wide": 12, "narrow": 16}
PERCENTILE = 30           # per-pixel percentile of the clear observations (50 = median)
INVALID_SCL = {0, 1, 3, 8, 9, 10}   # no data, saturated, cloud shadow, cloud med/high, cirrus
WATER_SCL = 6
WEBP_QUALITY = 85
WORKERS = 6


def lonlat_bbox(level):
    from pyproj import Transformer
    b = level["bounds"]
    t = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
    xs, ys = t.transform([b["x0"], b["x1"], b["x0"], b["x1"]], [b["y0"], b["y0"], b["y1"], b["y1"]])
    return [min(xs), min(ys), max(xs), max(ys)]


def search(bbox, per_tile):
    features = []
    for dates in DATE_RANGES:
        body = {"collections": ["sentinel-2-l2a"], "bbox": bbox, "datetime": dates,
                "query": {"eo:cloud_cover": {"lt": MAX_CLOUD}}, "limit": 1000}
        r = requests.post(STAC, json=body, timeout=120)
        r.raise_for_status()
        features += r.json()["features"]
    by_tile = {}
    for f in features:
        by_tile.setdefault(f["properties"]["s2:mgrs_tile"], []).append(f)
    picked = []
    for tile, items in sorted(by_tile.items()):
        items.sort(key=lambda f: f["properties"]["eo:cloud_cover"])
        picked += items[:per_tile]
    return picked


def grid(level, size=None):
    b = level["bounds"]
    cols = size or level["mapCols"]
    rows = size or level["mapRows"]
    px = (b["x1"] - b["x0"]) / (cols - 1)
    py = (b["y1"] - b["y0"]) / (rows - 1)
    # node-registered: pixel centres on the grid nodes, like the terrain maps
    return (b["x0"] - px / 2, b["y0"] - py / 2, b["x1"] + px / 2, b["y1"] + py / 2), cols, rows


def warp_item(item, name, bounds, cols, rows, token):
    path = CACHE / f"{name}_{item['id']}.npz"
    if path.exists():
        z = np.load(path)
        return z["rgb"], z["scl"]
    common = dict(format="MEM", dstSRS=CRS, outputBounds=bounds, width=cols, height=rows,
                  multithread=True, warpMemoryLimit=1024)
    href = lambda a: "/vsicurl/" + item["assets"][a]["href"] + "?" + token
    vis = gdal.Warp("", href("visual"), resampleAlg="average", srcNodata=0, dstNodata=0, **common)
    rgb = np.stack([vis.GetRasterBand(i + 1).ReadAsArray() for i in range(3)]).astype(np.uint8)
    scl = gdal.Warp("", href("SCL"), resampleAlg="mode", srcNodata=0, dstNodata=0, **common)
    scl = scl.GetRasterBand(1).ReadAsArray().astype(np.uint8)
    vis = None
    np.savez_compressed(path, rgb=rgb, scl=scl)
    return rgb, scl


def crop(rgb, scl):
    """Keep only the part of a scene's grid it actually covers: (rgb, scl, row0, col0)."""
    rows = np.flatnonzero(scl.any(axis=1))
    cols = np.flatnonzero(scl.any(axis=0))
    r0, r1, c0, c1 = rows[0], rows[-1] + 1, cols[0], cols[-1] + 1
    return rgb[:, r0:r1, c0:c1].copy(), scl[r0:r1, c0:c1].copy(), r0, c0


def composite(scenes, rows, cols, block=64):
    """Per-pixel PERCENTILE of the valid observations, a block of rows at a time, using only the
    scenes that overlap each block (keeps memory to a few hundred MB)."""
    import warnings
    out = np.zeros((3, rows, cols), np.uint8)
    seen = np.zeros((rows, cols), bool)
    for b0 in range(0, rows, block):
        b1 = min(rows, b0 + block)
        parts = [s for s in scenes if s[2] < b1 and s[2] + s[1].shape[0] > b0]
        if not parts:
            continue
        stack = np.full((len(parts), 3, b1 - b0, cols), np.nan, np.float32)
        for k, (rgb, scl, r0, c0) in enumerate(parts):
            lo, hi = max(b0, r0), min(b1, r0 + scl.shape[0])
            sub_rgb = rgb[:, lo - r0:hi - r0].astype(np.float32)
            sub_scl = scl[lo - r0:hi - r0]
            bad = np.isin(sub_scl, list(INVALID_SCL)) | (sub_rgb.sum(axis=0) == 0)
            sub_rgb[:, bad] = np.nan
            stack[k, :, lo - b0:hi - b0, c0:c0 + scl.shape[1]] = sub_rgb
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            med = np.nanpercentile(stack, PERCENTILE, axis=0)
        ok = np.isfinite(med[0])
        out[:, b0:b1][:, ok] = np.clip(np.round(med[:, ok]), 0, 255).astype(np.uint8)
        seen[b0:b1] = ok
    return out, seen


def water_colour(scenes):
    samples = []
    for rgb, scl, _, _ in scenes:
        w = scl == WATER_SCL
        if w.any():
            samples.append(rgb[:, w][:, ::50])
    if not samples:
        return np.array([10, 20, 30], np.uint8)
    return np.median(np.concatenate(samples, axis=1), axis=1).astype(np.uint8)


def save_webp(rgb, path):
    bands, rows, cols = rgb.shape
    mem = gdal.GetDriverByName("MEM").Create("", cols, rows, bands, gdal.GDT_Byte)
    for b in range(bands):
        mem.GetRasterBand(b + 1).WriteArray(rgb[b])
    gdal.GetDriverByName("WEBP").CreateCopy(str(path), mem, options=[f"QUALITY={WEBP_QUALITY}"])
    mem = None
    Path(str(path) + ".aux.xml").unlink(missing_ok=True)


def build(name, level, token):
    bounds, cols, rows = grid(level)   # same grid as the normal / AO / water maps
    items = search(lonlat_bbox(level), SCENES_PER_TILE[name])
    print(f"{name}: {len(items)} scenes from "
          f"{len({i['properties']['s2:mgrs_tile'] for i in items})} tiles -> {cols}x{rows}")
    scenes, done = [], 0

    def job(item):
        try:
            return warp_item(item, name, bounds, cols, rows, token)
        except Exception as e:                      # one bad scene shouldn't sink the run
            print(f"  skipped {item['id']}: {e}")
            return None

    with ThreadPoolExecutor(WORKERS) as pool:
        for res in pool.map(job, items):
            done += 1
            if res is None:
                continue
            rgb, scl = res
            if (scl > 0).any():                      # drop scenes that miss this grid entirely
                scenes.append(crop(rgb, scl))
            if done % 10 == 0:
                print(f"  {done}/{len(items)} scenes read")

    out, seen = composite(scenes, rows, cols)
    fill = water_colour(scenes)
    out[:, ~seen] = fill[:, None]
    print(f"  {seen.mean() * 100:.1f}% covered by scenes; rest filled with water colour {fill.tolist()}")
    file = f"imagery_{name}.webp"
    save_webp(out, OUT / file)
    return {"file": file, "cols": cols, "rows": rows, "dates": DATE_RANGES, "percentile": PERCENTILE,
            "scenes": [i["id"] for i in items]}


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    token = requests.get(SAS, timeout=60).json()["token"]
    terrain = json.loads((OUT / "terrain.json").read_text(encoding="utf-8"))
    for name in ("wide", "narrow"):
        terrain[name]["imagery"] = build(name, terrain[name], token)
    (OUT / "terrain.json").write_text(json.dumps(terrain, indent=2), encoding="utf-8")
    meta_path = OUT / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        meta["terrain"] = terrain
        meta_path.write_text(json.dumps(meta, separators=(",", ":")), encoding="utf-8")
    print("terrain.json / meta.json updated")


if __name__ == "__main__":
    main()
