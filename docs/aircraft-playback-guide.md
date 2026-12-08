# Build guide: 3D aircraft-track playback over terrain

Instructions for Claude on building an app that plays back recorded aircraft
tracks (ADS-B or similar) as glowing trails over 3D terrain, with a timeline you
can scrub. It covers two versions:

- **Version A, many aircraft, one at a time.** Thousands of aircraft over days or
  weeks. You find an aircraft by clicking it or searching, and one details panel
  follows it. Reference: `oshkosh` (AirVenture 2026: 26k tracks, 5.4k aircraft,
  11 days).
- **Version B, few aircraft, live feed.** Tens of aircraft over hours. A running
  list shows every aircraft in the air right now. Rows expand for details and can
  be pinned so the camera follows that aircraft. Reference: `aerial-firefighting`
  (Palisades fire, one day).

Both apps sit beside each other in `C:\Users\pet14110\ClaudeProjects\`. **Copy
their modules and adapt them; don't re-derive them.** Paths below are relative
to those repos. The older `aerial-firefighting/docs/build-guide.md` (GPS trails
on one DEM) has deeper notes on the trail shader, depth of field and motion
blur; read it when you work on those.

---

## 0. How to work with this user

- **Outline first.** For a new project, inspect the data, then send the
  approach, the choice of version (§1) and your questions. Write no code until
  the user replies.
- **No copywriting.** All UI text lives in `src/strings.js` (`COPY`). Use Lorem
  ipsum of realistic length until the user supplies text or asks you to draft
  it. Text the user gives verbatim, like a data credit, is fine.
- **Mockups show layout and intent.** Match the structure, use judgement on
  spacing, type, contrast and accessibility, and mention notable departures.
- **Tuning is the user's job.** Every look value goes in `src/config.js` and is
  editable live through the dev editor (§2.9). Don't keep guessing at
  aesthetic values.
- **Git:** commit, push and open PRs only when asked. Once the repo exists, its
  `CLAUDE.md` holds the release flow (§6).

## 1. Choose the version

| | A: many aircraft | B: few aircraft |
| --- | --- | --- |
| Airframes | hundreds to thousands | up to ~60 |
| Aircraft in the air at once | up to hundreds | up to ~25 (fits a list) |
| Time span | days to weeks | hours to a day or two |
| Finding an aircraft | click it, or search tail / type | scan the list |
| Details | one panel, follows the airframe across flights | one expandable row per aircraft |
| Camera | flies to a searched aircraft | pin a row and the camera follows |
| Colour | aircraft category (from the ICAO type) | role from the data; or altitude / speed |
| Timeline extras | night shading, selected aircraft's flights | none needed |
| Trails | split into time chunks, only live chunks drawn | one draw call for everything |

If the counts fall between the two, ask the user. The main question is
whether the list of aircraft in the air at once stays short enough to read.

## 2. Shared foundation

### 2.1 Stack and files

Vite + three.js, plain JS, no framework. `public/data/` holds generated assets
(committed); `data/` holds source data (gitignored); `scripts/` builds one from
the other.

```
index.html          canvas, timeline, panels, dialogs (info, phone notice), credit
src/config.js       every tunable value: look, lighting, camera, fx, playback, UI colours
src/strings.js      COPY: every piece of UI text
src/main.js         loads data, wires modules, refresh(), the frame loop, dev-only hooks
src/terrain.js      two-level LOD terrain, imagery, water, heightAt(), raycast()
src/edgeFade.js     circular scene edge shared by terrain, trails and heads (A; optional in B)
src/trails.js       instanced trail shader + depth-only twin
src/heads.js        one glowing point per track at the current position
src/aircraftPicker.js  hover ring + click / tap to select, ring stays on the selection
src/camera.js       map-style rig: tilt follows zoom, momentum, north lock, flyTo, follow
src/fx.js           depth prepass -> depth of field -> camera motion blur
src/daylight.js     real sun position -> sky / sun light by playback time
src/background.js   radial gradient, colours inverted through tone mapping
src/airports.js, src/labels.js   airport markers, airport and city labels
src/timeline.js     play/pause, scrubber, speed steps, keyboard
src/info.js         info window on load; playback starts when it's first closed
src/phoneNotice.js  "best on a bigger screen" dialog on phones
src/style.css       glass panels, timeline, lists, dialogs
```

Version A adds `categories.js`, `legend.js`, `aircraftPanel.js` and `search.js`.
Version B adds `aircraftList.js` and `colorBy.js` (§3, §4).

Composer order: `scene pass (fx) → depth of field → motion blur → UnrealBloom
(half resolution) → OutputPass`. Use ACES tone mapping and `FogExp2` toward the
background colour, with density `fogAmount / zoomDistance`, so haze looks the
same at every zoom. Labels are drawn after post-processing, straight to the
screen, so they stay crisp.

### 2.2 Inspect the data before proposing anything

Report in the outline:

- **Source and format:** ADS-B archive (adsb.lol), a vendor export
  (aerial-firefighting used FlightAware data: one GeoJSON point per report), or
  something else. Note which of these
  exist: time, lat/lon, barometric and geometric altitude, on-ground flag,
  ground speed, track, callsign, registration, ICAO type, owner, role.
- **Volume:** points, airframes, flights, time span, reporting interval, gaps.
- **Altitude reference:** barometric (pressure altitude, off by the weather),
  geometric (GNSS, ellipsoid), or already AGL / MSL.
- **What's in and out:** time window (in local time, with its UTC equivalent)
  and area (radius from a point, or a box).
- **Counts per §1** to pick the version.

### 2.3 Getting ADS-B data (adsb.lol)

From `oshkosh/scripts/`. Run with a project `.venv` (DuckDB, numpy, pyproj)
and `python -I`.

1. **`fetch_and_filter.py`:** downloads the `adsblol/globe_history_<year>`
   GitHub release for each UTC day (tag `v<YYYY.MM.DD>-planes-readsb-prod-0`,
   a tar split into ~2 GB parts of gzipped readsb `trace_full` JSON per
   aircraft). It streams the tar without unpacking it and keeps points inside
   the window and radius (a box test, then great-circle distance). It writes
   `data/daily/<date>.csv` and deletes the raw parts. It downloads the next day
   while filtering the current one, and resumes by skipping days already done.
   Expect about 4 GB a day to download.
   - Keep everything at this stage (ground points, stale points, every source
     type). Filter later, so changing your mind doesn't mean downloading again.
   - The local-time window usually needs one more UTC day at one end.
2. **`collate.py`:** DuckDB merges the daily CSVs, sorted by `icao, unix_ts`,
   with repeats at day boundaries removed. It writes CSV and Parquet; use the
   Parquet for everything after.
3. **`filter_airshow.py`** (rename for the project): splits each aircraft into
   flights and keeps the relevant ones (§2.4).

Registration, type, description and owner come with each trace from the
adsb.lol aircraft database. For categories, get the ICAO type table from
[tar1090-db](https://github.com/wiedehopf/tar1090-db) (`db/icao_aircraft_types2.js`,
gzipped JSON `{type: [name, class, wtc]}`). `class` is like `L2J`: landplane,
2 engines, jet.

### 2.4 Flights

A **track** is one continuous stretch of one aircraft. Every module works on
tracks.

- Split each aircraft's points where reports stop for more than `MAX_GAP` (20
  min in A, 5 min in B), and at landings and take-offs.
- On-ground runs shorter than `MIN_GROUND` (30 s) don't count as landings:
  `on_ground` flickers during the roll-out.
- Give each track a role: arrival, departure, local (both), pass (low pass or
  go-around), ground (never airborne). Version B often gets the role from the
  data (tanker, helicopter, lead plane…) instead.
- Keep a track if it touches a site of interest (on the ground or below site
  elevation + 1,500 ft within a radius). Pure overflights add clutter.
- **Ground-only tracks:** taxiing makes up half the Oshkosh tracks. Decide with
  the user whether they stay. Version B dropped them (on-ground and under 40 kt).

### 2.5 Heights

- **Barometric altitude** is pressure altitude (29.92 inHg). It's off from true
  altitude by the day's weather, by up to ±250 ft at Oshkosh. Correct it per
  hour: take the median barometric altitude above field elevation of arriving
  aircraft at their last airborne point at the airport. Leave departures out:
  they're often already climbing. Fill hours without enough samples from the
  nearest hour.
- Smooth lightly (a centred moving average over ~5 points).
- Keep airborne points at least 3 m above the **rendered** terrain mesh, not
  only the true ground; the mesh is coarser and cuts through low tracks. Ground
  points sit on the mesh.
- Drop stale positions and single-point spikes faster than ~350 m/s (in and
  out).
- **Simplify** with time-aware Douglas–Peucker. Drop a point when the line
  between its neighbours passes within 6 m of where the aircraft was at that
  moment. That keeps timing right and halved the Oshkosh points.

### 2.6 Coordinates and output

- **World space:** a UTM zone (pyproj), in metres from a reference point
  (the airport): x east, z **south** (three.js: north is −z), y up from the
  reference elevation. Vertical exaggeration scales one `world` group in y
  (×3 at Oshkosh), so x/z distances stay true metres.
- **`flights.bin`:** float32 little-endian `[x, y, z, t]` per point,
  `t` = seconds since `startTime`. One track after another, **tracks sorted by
  start time**, each track sorted by t. Heads and trails rely on that order to
  visit only tracks that can be live.
- **`meta.json`:** `startTime` (ISO UTC), `duration`, `origin` (lat, lon,
  elevation), `roles`, `flights: { file, points }`,
  `tracks: [{ start, count, tStart, tEnd, role, a }]`, plus
  - A: `aircraft: [[tail, type, owner, class], …]`, indexed by `track.a`;
    one row per airframe, so the panel and search can follow it.
  - B: callsign, type and operator on each track (few enough that repeating
    them doesn't matter).
  - `terrain`: a copy of `terrain.json`, so the app loads one file.
- **Encoding:** always `open(…, encoding="utf-8")`. The Windows default
  (cp1252) garbles names.
- Registry text is often in capitals: title-case it in the script, keeping
  "LLC", "Inc", roman numerals and the like.

### 2.7 Terrain, imagery, water

From either app (`prep_terrain.py`, `prep_imagery.py`, `prep_water.py`,
`terrain.js`). Run them with the ArcGIS Pro Python (GDAL, scipy, Pillow,
requests).

- **Two levels**, each drawn as LOD tiles that pick a mesh step by on-screen
  error. Oshkosh: a wide 230 km box from the 1″ DEM (240 m mesh) and a narrow
  32 km box around the airport from the 1/3″ DEM (40 m mesh, 10 m maps). The
  narrow box is snapped to wide mesh lines, and its border follows the wide
  surface, so the levels meet without cracks.
- **Maps per level:** uint16 heights; object-space normal map (WebP); sky-view
  AO (16 azimuths, horizon march; the biggest lighting win); Sentinel-2
  cloud-free composite (Microsoft Planetary Computer, low percentile of 12–16
  scenes so haze doesn't win; cached); water mask (OSM water, ≥ 5,000 m², no
  wetlands). Imagery and water are blended in the terrain shader, with a blend
  mode, strength, brightness and saturation in `CONFIG`.
- **Scene edge (A):** the data is a circle (70 mi), so terrain, trails and heads
  fade out together over the last ~14 mi (`edgeFade.js`). The terrain is drawn
  transparent so the background shows through.
- **Airport extras:** a marker and label (`prep_places.py`, `airports.js`,
  `labels.js`). Oshkosh outlines the airport footprint with a signed-distance
  texture, so the line stays sharp at any zoom. Firefighting paints runway
  rectangles into the terrain shader.
- **City labels:** Census incorporated places, in two tiers. Big cities always
  show; nearby smaller ones show once zoomed in.

### 2.8 Rendering recipes

- **Trails (`trails.js`):** one instanced quad per segment, reading prev /
  start / end / next from one padded interleaved buffer (offsets 0 / 4 / 8 /
  12). A per-point track id collapses segments that cross a track boundary.
  Use mitered joins, never overlapping caps, which bead under additive
  blending. Time is a uniform, so scrubbing never rebuilds geometry. Brightness
  fades from a head streak (`headLength`) to a floor (`fadeTime`, `trailFloor`)
  and disappears after `trailLifetime`. Use additive blending without depth
  writes. A depth-only twin, on its own layer and **a sibling, not a child**,
  lets depth of field see the trails.
- **Heads (`heads.js`):** `THREE.Points` with one point per track,
  interpolated at the current time. They fade out `headLinger` after the last
  fix. The halo is in the category / role colour, the core a lighter tint.
  Size attenuates gently with view depth, clamped. It exposes `positions` and
  `setTime(t)` so the picker and camera can use them.
- **Picker (`aircraftPicker.js`, use the Oshkosh version):** project the live
  heads every frame (aircraft move under a still pointer) and ring the nearest
  within `hoverRadius` (16 px).
  - **Select on `pointerup`** at the release point, not on `click`. iPad Safari
    doesn't reliably fire `click` on a canvas with touch handling.
  - Touch gets a bigger reach (`tapRadius`, 32 px).
  - A press that moved more than a few px, or that had a second finger, is a
    drag. Handle `pointercancel`. Clear the press state synchronously, not in a
    `setTimeout`, or a quick second click reads as a second finger.
  - After a touch release, mark the pointer as outside, so no hover ring sticks.
  - The selection ring stays on the selected track.
- **Camera (`camera.js`):** OrbitControls with tilt tied to zoom (top-down when
  far, `tiltMax` when near), a zoom-speed ramp, wheel momentum, pinch that
  follows the fingers, two-finger twist, a north lock when zoomed out, and the
  target eased onto `heightAt()` and clamped to the scene. `flyTo(x, z,
  distance)` eases there over `cameraFlyTime`. `follow(getPos, distance,
  onBreak)` tracks a moving point until the user pans. Near and far planes
  scale with zoom distance.
- **Effects (`fx.js`):** depth of field scaled by tilt (none top-down), with
  autofocus on fresh trails near the screen centre, else the terrain. Camera
  motion blur runs only while the camera moves. Skip the depth prepass when
  neither is active.
- **Daylight (`daylight.js`):** the sun's real position at the scene's lat/lon
  and the playback time picks interpolated `daylightStops` (night, twilight,
  golden hour, day) for sky and sun intensity and tint. The light comes from
  the sun's azimuth, never lower than `sunMinElevation`.
- **Timeline (`timeline.js`):** a bottom bar with play/pause, start and end
  stamps, a scrubber and speed steps. Times are wall-clock time at the event
  (`Intl.DateTimeFormat` with `CONFIG.timeZone`), whatever the viewer's zone.
  Space plays and pauses; arrow keys step `keyboardStep`. Clamp frame `dt` to
  0.1 s. `onSeek` fires only on user scrubs, not playback.
- **Glass UI:** panels use a translucent background with `backdrop-filter`.
  Interface colours (`accentColor`, `playheadColor`, `focusColor`) live in
  `CONFIG` and reach the CSS as custom properties, so the dev editor can set
  them.

### 2.9 Dev editor

Use the linked `carto-dev-editor` (`../carto-dev-editor`, see its README). It
replaces the older hand-made `panel.js` from aerial-firefighting.

- Install it with `npm install -D ../carto-dev-editor`. Load the Vite plugin
  only when `command === 'serve'`, listing `copy: ['src/strings.js']`,
  `css: ['src/style.css']` and `config: ['src/config.js']`.
- In `main.js`, under `import.meta.env.DEV` only, register the settings:
  `editor.register('settings', { refresh, fields, camera: { get } })`.
  - `fields` hides values that aren't for tuning (`false`) or gives ranges and
    units.
  - `camera.get` returns the current view as `CONFIG.startTarget` /
    `startZoomDistance`, so the user can save the opening view.
- **`refresh()`** reapplies everything in `CONFIG` (materials, uniforms, bloom,
  CSS variables) and copy (`applyCopy()`). The editor calls it after each edit.
  Read `CONFIG` and `COPY` when drawing, not once at load.
- Expose `window.__viz = { frame, timeline, rig, heads, picker, … }` under the
  same `DEV` check, for testing.
- The deploy workflow removes the package from `package.json` before
  installing (§6), so **production code must never import it**.

### 2.10 Shell and dialogs

- **Loading:** a spinner with `COPY.loading` until the data is in;
  `COPY.loadError` if `init()` throws.
- **Info window (`info.js`):** a `<dialog>` that opens on load, with context and
  how to use the app. An info button reopens it. Playback (`CONFIG.autoplay`)
  starts when it's **first** closed.
- **Phone notice (`phoneNotice.js`):** a phone is
  `(pointer: coarse) and (max-width: 599px)` or `(pointer: coarse) and
  (max-height: 499px)` (held sideways). It opens over the loading screen at
  once, and the info window waits for its `closed` promise. Tablets don't get
  it.
- **Credit:** bottom right, as a byline and a data credit (sources, imagery,
  type database), from `COPY`.
- **Zoom-to-event button:** top right, `flyTo(eventViewTarget,
  eventViewDistance)`.

## 3. Version A: many aircraft, one at a time (Oshkosh)

- **Categories (`categories.js`):** `groupOf(class)` maps the ICAO class to a
  colour group: single-engine prop, multi-engine prop, turboprop, jet,
  helicopter, other (gyroplanes, gliders, airships, unknown). `categoryText()`
  builds the panel's "Twin-engine jet" from `COPY.category` parts. Colours are
  in `CONFIG.categoryColors`. Trails pick them from a uniform array through a
  per-point category index.
- **Legend (`legend.js`):** the category swatches, opened and closed by a
  button beside the info button (`legendOpen`).
- **Chunked trails:** days of tracks are far more than are ever visible.
  Split tracks (already in start order) into chunks. Draw a chunk only while
  its time range, plus `trailLifetime` (3 h), contains the playhead. Heads walk
  only the tracks that can be live, using the start-time order.
- **Details panel (`aircraftPanel.js`), top left under the search box:**
  - Shows the tail number in a heading tinted with the category colour, then
    type, category and owner (each only when known), then altitude (ft MSL),
    ground speed (kt, averaged over 30 s) and heading.
  - Values come from the track itself, so they match what's drawn. Refresh 4×
    a second.
  - **It follows the airframe, not one flight.** It shows the flight in
    progress, or between flights the last one flown (values frozen at its end).
    Before the first flight, it shows that flight's start. `onTrack(i)` moves
    the selection ring to the shown track.
  - **Between flights it dims** (`.ap-idle`): half saturation via CSS relative
    colour (`hsl(from var(--ap-cat) h calc(s * 0.5) l)`, a registered
    `@property` so it transitions) and 70% opacity. Not greyscale, which reads
    as the "other" category. The stats show a dash.
  - **Stats layout:** a 3-column grid (`repeat(3, minmax(0, 1fr))`), `nowrap`,
    with fixed label positions. Size it for the longest values so nothing jumps
    as digits change. Stack to one column on narrow screens.
- **Search (`search.js`), top left:** an ARIA combobox (`role=combobox`, a
  listbox, `aria-activedescendant`).
  - Matching ignores case, spaces and punctuation. Order: tails that start
    with the query, then tails that contain it (shortest first), then type
    matches (by tail). Cap at 50 results; the list scrolls.
  - Arrow keys move, Enter picks, Escape clears. Pick on `pointerdown` so it
    happens before the input blurs. Only aircraft with tracks are searchable.
  - On pick, open the aircraft's flight in progress, else its next, else its
    last. If it's in the air now, `flyTo` it at `searchViewDistance`.
  - One aircraft at a time; the same `select(i)` as clicking.
- **Timeline extras:**
  - **Nights:** sample `sunPosition` every 120 s. Night is elevation below
    −0.833°. Each night is a darker `<i>` span in a lane inset by half the
    range thumb, so it lines up with the scrubber. It's widened by a blur
    width with a `mask-image` fade, and nights at either end run past the bar
    so they're fully dark to the end.
  - **Selected aircraft's flights:** `setFlights([[tStart, tEnd], …], colour)`
    marks them in the category colour.
  - **Draggable time bubble** above the playhead: pointer capture, keep the
    grab offset, and map `clientX` onto the same inset scale as the input.
- **Start view and speeds:** opening view zoomed out over the whole circle.
  Speeds 60×–7200× (default 300×), and arrow keys step an hour.
- **Payload:** `flights.bin` dominates. Oshkosh is ~47 MB per first visit
  gzipped, ~2,000 visits a month on the GitHub Pages 100 GB soft limit. If
  traffic matters, quantise (int16 positions, delta times) or host
  `public/data/` elsewhere.

## 4. Version B: few aircraft, live feed (aerial-firefighting)

- **Aircraft list (`aircraftList.js`), top left:**
  - One row per **callsign** (its sorties grouped), listing the aircraft in the
    air at the playback time, ordered by take-off so new arrivals join at the
    bottom.
  - Rows slide in and out (`.ac-enter` / `.ac-leave`, with a timer fallback in
    case the animation never runs). Rebuild the set only when the active
    aircraft change, keeping existing rows and their focus in place.
  - Each row is tinted with its role colour and expands to show type,
    operator, altitude, ground speed (30 s average) and time since take-off.
    Refresh 4× a second.
  - **Pin:** the row's pin button calls `rig.follow()` with the aircraft's
    interpolated position, so the camera follows it. A pinned aircraft stays
    listed and pinned after it lands. A user seek outside its flight unpins it
    (`seek(t)` from the timeline's `onSeek`). A pan breaks the follow and
    unpins.
  - Clicking an aircraft in the scene opens its row and scrolls it into view;
    a double-click pins it.
- **Colour by (`colorBy.js`):** a menu at the top of the list colours trails
  and heads by type / role (default), altitude or speed. The ramps are Fabio
  Crameri's Scientific Colour Maps (`@vizhub/scientific-colormaps`), with the
  scheme per variable in `CONFIG`. Altitude and speed are worked out once per
  point at load (speed over a ±15 s window, so jitter doesn't flicker). The
  current ramp is a 256-step lookup texture for the trail shader. List rows
  always keep the role colours.
- **Legend:** in the list header. By type, it lists every role, with roles
  that share a colour merged under the shortest name; hovering or focusing one
  shows `COPY.roleDescriptions`. By altitude or speed, it shows the ramp with
  its range.
- **Trails:** everything fits in one draw call; no chunking. A long
  `trailLifetime` (9 h) lets the day's pattern build up.
- **Timeline:** the plain bar is enough: speeds 60×–600×, arrow keys step 10 min.
- **Event overlays:** whatever the story needs, draped by the terrain shader
  or drawn as markers. Firefighting has fire perimeter versions as
  signed-distance fields that morph over time, and dip sites as droplet
  markers.

## 5. Verifying in the built-in browser

- **Launch config:** add the dev server to the **workspace**
  `ClaudeProjects/.claude/launch.json` (`npm --prefix <app> run dev`, a free
  port). A launch.json inside the app folder isn't read.
- **Drive it like the user would:** set the range input and fire `input` to
  scrub, dispatch `WheelEvent`s to zoom, and dispatch PointerEvents
  (`pointerType: 'touch'` too) for picking. Read state through `window.__viz`;
  call `__viz.frame(performance.now())` to step a frame.
- **Hidden or background tabs freeze things:** no `requestAnimationFrame`,
  animations stuck at frame 0 (an element reads opacity 0), and dialog `close`
  events deferred. Check `document.hidden` and front the tab before concluding
  something is broken. Finish animations
  (`el.getAnimations().forEach(a => a.finish())`) before measuring.
- **Pick a test time with traffic:** midnight may have nothing flying.
- **Phones:** `resize_window` mobile emulates a coarse pointer, so the phone
  notice and touch paths show. Reset to desktop afterwards.
- **Old errors:** the console keeps errors from earlier HMR reloads. Compare
  the `?t=` stamp with the current module before chasing one.
- **Live check after a release:** the new bundle is served, data returns 200,
  no console errors, no `__viz`, no dev editor.

## 6. Publishing (same setup as the user's other apps)

1. `vite.config.js`: `base: './'`, and the dev editor plugin only when serving.
   Data path: `` `${import.meta.env.BASE_URL}data/` ``.
2. `.gitignore`: `data/`, GIS working folders, `.venv/`, `scripts/.cache/`,
   `node_modules/`, `dist/`, screenshots or inspo folders.
   `.gitattributes`: `*.bin`, `*.png` and `*.webp` are binary. GitHub rejects
   files over 100 MB; keep `flights.bin` under that.
3. Copy `.github/workflows/deploy-pages.yml` from `oshkosh`. On push to `main`
   it removes `devDependencies.carto-dev-editor`, runs `npm install` and
   `npm run build`, and deploys `dist` in a separate job.
4. Write a README (what it is, how to run, controls, how it works, how to
   rebuild the data, columns) and a `CLAUDE.md` with the branch and release
   rules, copied from `oshkosh/CLAUDE.md`.
5. Create the repo:
   1. `git init -b main`, then commit.
   2. `gh repo create peterincan95/<name> --public --source . --remote origin`.
   3. Enable Pages before the first push:
      `gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`.
   4. Push `main`.
   5. Create `dev` from `main` and push it.
   6. `gh repo edit --default-branch dev --homepage <pages url>`.
6. **Releases** (when the user asks):
   1. Open a `dev` → `main` PR and merge it with a merge commit, keeping `dev`.
   2. Wait for "Deploy to GitHub Pages" and check the live site (§5).
   3. Open a `main` → `dev` sync PR and merge it without `--delete-branch`.
   4. Pull `dev`.
7. Offer to add the app to `interactives-gallery` (a `site.json` entry plus a
   16:10 WebP screenshot). Ask first; it's a separate public repo.
