# Redline

**Latest build:** [Open Redline (standalone HTML)](https://gingaavenga.github.io/Redline/) · [Direct file](https://gingaavenga.github.io/Redline/redline-standalone.html)

Idle motorsport management game built with plain HTML, CSS, and ES modules (zero runtime dependencies; Node.js is used only for bundling and headless tests). Manage a team from Kart Club across 13 series in four career branches (open-wheel, American open-wheel, stock car, and sports car/endurance) over 18 real-world OpenStreetMap circuits.

## Running and building

GitHub Pages deploys `redline-standalone.html` automatically via [`.github/workflows/pages.yml`](.github/workflows/pages.yml) on pushes to `main` and manual workflow dispatch.

### Standalone bundle (works from `file://`)

```sh
npm run build
# outputs redline-standalone.html (gitignored)
```

### Local dev server (unbundled ES modules)

```sh
npm start
# serves index.html at http://localhost:8000
```

Append `#dev` to the URL for the developer bar (`+ cash`, `+ fame`, `1×`, `4×`, `16×`).

## Features

- **Physics and simulation:** Headless 2D rigid-body vehicle model with Pacejka lateral tires, oval banking, surface friction (`asphalt`, `pit`, `kerb`, `grass`, `gravel`), OBB car-car and car-wall impulse collisions, physical drivable pit lanes, spin/crash recovery, safety cars/cautions, and recovery trucks.
- **Series systems:** DRS (Formula 2), Overtake Mode and active aero (Grand Prix), push-to-pass (Indy NXT/IndyCar), hybrid ERS (IndyCar/Hypercar), drafting and two-tire stops (stock cars), Balance of Performance success ballast (GT4/GT3), and fuel stints (LMP2/Hypercar).
- **Real-world circuits:** 18 circuits (2 kart, 8 road, 2 street, 6 banked ovals) scaled in real meters with surrounding environment geometry imported from OpenStreetMap.
- **Rendering and camera:** Top-down Canvas 2D with regional daylight themes, procedural surface textures, offscreen environment cache, kerbs and brake boards, series-specific car art, smooth follow/overview camera, interactive minimap, crash effects, and `prefers-reduced-motion` support.
- **Race control:** Conserve/Normal/Push modes, manual or automated pit wall policy (wear threshold, safety-car pits, late push, wear conservation, auto-start), `1×`/`2×`/`5×`/`10×` speed with auto-slow on close battles, incidents, pit windows, and the final lap, live input telemetry, and keyboard shortcuts (`1`–`3` mode, `[` `]` speed, `B` box, `F` follow, `Space` start/next).
- **Progression:** Per-series Car, Driver, and Team Operations skill trees; real-world-scale budgets ($40K Kart Club to $140M Grand Prix, 1.6× cost growth per level); position, lap, and sector payouts; persistent 10-car seasons with championship bonuses; 10-race sponsor contracts (lap, podium, or clean-race bonuses); browser `localStorage` saves (`redline-v3`); and offline progression at half rate for up to 8 hours. Promotion requires both enough feeder-series fame and a completed feeder garage.

## Project layout

| Path | Role |
| --- | --- |
| `index.html` | App shell, styles, HUD, strategy drawer, garage, season/sponsor panels, career tree |
| `js/data.js` | 13 series tiers, career branches, car footprints, points table, fictional liveries and drivers |
| `js/osm-data.js` | Imported OpenStreetMap track centerlines and environment polygons for all 18 circuits |
| `js/tracks.js` | Circuit metadata (corner weight, wear/crash multipliers, pit loss, oval banking) |
| `js/geometry.js` | Catmull-Rom smoothing, even resampling, minimum-curvature racing line, speed profile, banking, pit-lane geometry, surface lookup |
| `js/physics.js` | 2D rigid-body dynamics, Pacejka lateral tire model, surface grip, car-car and car-wall OBB impulse collisions |
| `js/sim.js` | Headless race simulation, AI racecraft, pit wall policy, series systems, incidents, safety car, recovery trucks, excitement detection |
| `js/skills.js` | Per-series Car/Driver/Team Operations skill trees, driver archetypes, player/AI stats, promotion checks |
| `js/economy.js` | Series garage budgets, 1.6× upgrade pricing, position/lap/sector prize formulas |
| `js/season.js` | Persistent seasons, standings, championship bonuses, 10-race sponsor contracts, offline progression |
| `js/flavor.js` | Team journal upgrade story lines per series and level |
| `js/render-env.js` | Regional daylight themes, procedural surface patterns, offscreen environment cache |
| `js/render-art.js` | Track art (kerbs, runoff, brake boards, pit lane) and series-specific top-down car rendering |
| `js/render.js` | Live canvas viewport, broadcast/follow camera, minimap, HUD markers, skid marks and crash effects |
| `js/main.js` | Browser shell, `localStorage` save/migration, offline catch-up, animation loop, controls, `#dev` bar |
| `tools/build-html.mjs` | Bundles `index.html` and `js/*.js` into `redline-standalone.html` |
| `tools/import-osm.mjs` | Overpass API CLI for importing circuit tracks and environment geometry from OpenStreetMap |
| `.github/workflows/pages.yml` | Builds and deploys `redline-standalone.html` to GitHub Pages |

## Scripts and tests

| Command | Purpose |
| --- | --- |
| `npm run build` | Bundle `redline-standalone.html` (`tools/build-html.mjs`) |
| `npm start` | Serve `index.html` locally on port `8000` |
| `npm run check` | Core assertions across economy, skill trees, pit policy, seasons, sponsors, offline catch-up, collisions, and all 18 circuits (`tools/check.mjs`) |
| `node tools/physics-unit-test.mjs` | Unit tests for vehicle dynamics, tires, and OBB collisions |
| `node tools/force-physics-test.mjs` | Integration tests for force physics, drivable pit lane, and track completion |
| `npm run pacing:test` | Lap time, sector event, and `isExciting` auto-slow checks (`tools/pacing-test.mjs`) |
| `npm run geo:test` | Real-meter track widths, spline smoothing, and car scale checks (`tools/geometry-scale-test.mjs`) |
| `npm run render:test` | Headless mock-canvas checks for environment themes and track rendering (`tools/render-env-test.mjs`) |
| `npm run osm:test` | OSM way filtering, loop stitching, and environment pruning tests (`tools/osm-test.mjs`) |
| `npm run physics` | Headless race stats across series: finishing positions, lap times, incidents, and overlap frame count (`tools/physics.mjs`) |
| `npm run underdog` | Win, podium, top-6, DNF, and safety-car rates by garage completion (`tools/underdog.mjs`) |
| `npm run career` | Simulated career time to max a series garage (`tools/progression.mjs`) |
| `npm run calibrate` | Tunes race purses to hit target active hours per series depth (`tools/calibrate.mjs`) |

## Notes

- Circuit layouts and surrounding features use OpenStreetMap data (`© OpenStreetMap contributors`). Real circuit names are used in this prototype; commercial distribution would require licences or renamed circuits.
- All teams, sponsors, and drivers are fictional.
