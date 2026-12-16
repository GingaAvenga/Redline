# Redline

**Latest build:** [Open Redline (standalone HTML)](https://gingaavenga.github.io/Redline/) · [Direct file](https://gingaavenga.github.io/Redline/redline-standalone.html) (live once GitHub Pages is enabled for the repository with "GitHub Actions" as the source)

Idle motorsport management game built with plain HTML, CSS, ES modules, and Three.js (`0.170.0` via jsDelivr CDN; Node.js is used only for bundling and headless tests). Manage a team from Kart Club across 13 series in four career branches (open-wheel, American open-wheel, stock car, and sports car/endurance) over 18 real-world OpenStreetMap circuits.

## Running and building

GitHub Pages deploys `redline-standalone.html` automatically via [`.github/workflows/pages.yml`](.github/workflows/pages.yml) on pushes to `main` and manual workflow dispatch.

### Standalone bundle (requires internet for Three.js CDN)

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
- **Rendering and camera:** Three.js 3D isometric diorama (`models3d.js`, `track3d-math.js`, `render.js`) with regional skies that change from daylight to floodlit night, procedural sky-dome IBL and PBR textures, animated water, extruded OSM buildings/grandstands/forests, smooth follow/overview camera, a TV camera that cuts to the most exciting battle or incident on track, interactive minimap, crash effects, and `prefers-reduced-motion` support.
- **Race control:** Conserve/Normal/Push modes, manual or automated pit wall policy (wear threshold, safety-car pits, late push, wear conservation, auto-start), `1×`/`2×`/`5×`/`10×` speed with auto-slow on close battles, incidents, pit windows, and the final lap, live input telemetry, and keyboard shortcuts (`1`–`3` mode, `[` `]` speed, `B` box, `F` follow, `T` TV camera, `Space` start/next).
- **Goals and race story:** a next-goals strip (upgrade to save for, promotion progress, championship fight), a championship rival tagged in every race, a post-race story (grid to finish, laps led, fastest lap, clean race, rival result) and a fastest-lap bonus (cash, fame and a championship point for a top-10 finisher).
- **Progression:** Per-series Car, Driver, and Team Operations skill trees; real-world-scale budgets ($40K Kart Club to $140M Grand Prix, 1.6× cost growth per level); position, lap, and sector payouts; persistent 10-car seasons with championship bonuses; 10-race sponsor contracts (lap, podium, or clean-race bonuses); browser `localStorage` saves (`redline-v3`); and offline progression at half rate for up to 8 hours. Promotion requires both enough feeder-series fame and a completed feeder garage.

### Reading a race

The leader’s progress sets the time of day. As daylight fades, the circuit lights come on. Closed cars and service vehicles light the road ahead. Yellow panels flash near local hazards or around the circuit during a safety car or virtual safety car period. Brake discs heat up under braking and cool with airflow.

The four most audible race cars get full engine voices. The mix follows the camera microphone and accounts for barriers. Gear changes trigger cuts on the audio clock, even when the display misses the short cut.

The timing panel follows your car even when TV cuts away. The arrows show places gained or lost since the grid. The driving mode reflects pit-wall overrides. After each lap the panel compares your time with your previous best in this series at this track. With sound enabled, two rising notes mark an improvement. During a stop, the panel shows service time and any wait for a safe release.

Press **S** or click **Send it** when your driver is closing on another car. The call lasts up to 20 seconds of race time. It lets the driver take a marginal opening if they can reach the other car and have room to pull out. Power, grip and driving mode stay the same. Committing starts a 25-second cooldown. Pitting, a caution affecting your car or losing control cancels the call.

On road courses, drivers can show the nose to invite a defensive move, leave space to accelerate earlier or take the outside to gain the inside at the next turn. Each driver remembers how often individual rivals covered the line or locked up or went off in those encounters. TV (**T**) looks for the setup and holds close pairs through a counterattack. Cycle cameras with **V**.

**Onboard** (**O**) puts the camera and microphone above the driver or on the roof. Select a car on the leaderboard to ride with it in a race or replay. Use **+** and **−** to adjust the field of view.

**Trackside** follows the cars from fixed barrier and tower positions with a microphone at each lens. Overlapping sectors let the camera pan and zoom through a corner or a close battle before handing off. TV usually holds each shot for 3–6 seconds of race time and can cut early for incidents or pit stops. Try it at 1× with sound (**M**) for a flyby.

Hover over the tire temperature to see wear, heat and flat spots by wheel. Traffic puts down rubber and scatters marbles. These affect grip and the choice of line. A two-tire stop replaces the more worn or flat-spotted side and keeps the other pair.

Use **Next pass** in replay to see up to six seconds of buildup. A pass requires the cars to trade a full car length on either side of the swap. The detector resets during safety cars, stops, spins and recovery. Replay restores the running order, drivetrain, tire condition and damage. The road surface is sampled every five simulated seconds.

Race earnings include sector payments already credited during the race, the finish prize, eligible fastest-lap cash and sponsor payments. Season bonuses appear separately.

## Project layout

| Path | Role |
| --- | --- |
| `index.html` | App shell, styles, HUD, strategy drawer, garage, season/sponsor panels, career tree |
| `js/data.js` | 13 series tiers, career branches, car footprints, points table, fictional liveries and drivers |
| `js/osm-data.js` | Imported OpenStreetMap track centerlines and environment polygons for all 18 circuits |
| `js/tracks.js` | Circuit metadata (corner weight, wear/crash multipliers, pit loss, oval banking) |
| `js/geometry.js` | Catmull-Rom smoothing of the OSM centrelines, even resampling, minimum-curvature racing line, speed profile, banking, pit-lane geometry, surface lookup |
| `js/drivetrain.js` | Series gearing, engine speed, shift timing, torque delivery and engine braking shared by physics and sound |
| `js/track-evolution.js` | Per-wheel tire condition, rut formation, rubber deposition and grip sampling |
| `js/pit-call.js` | Send it eligibility, expiry and cooldown |
| `js/trackside.js` | Trackside camera and microphone placement |
| `js/physics.js` | 2D rigid-body vehicle dynamics, 4-corner suspension, Pacejka lateral tire model, and surface grip |
| `js/collisions.js` | 2D OBB collision detection, sequential impulse contact solver, and barrier/pit-wall impacts |
| `js/sim.js` | Headless race simulation loop, vehicle stepping, collisions, boosts, scoring, telemetry, and excitement detection |
| `js/sim-ai.js` | AI racecraft: tactical racing line, overtaking/defence, speed planning, steering, pedals, and spin recovery |
| `js/sim-control.js` | Race control: pit lane, pit-wall policy, safety car, recovery trucks, track cleanliness, spills, and retirements |
| `js/skills.js` | Per-series Car/Driver/Team Operations skill trees, driver archetypes, player/AI stats, promotion checks |
| `js/economy.js` | Series garage budgets, 1.6× upgrade pricing, position/lap/sector prize formulas |
| `js/season.js` | Persistent seasons, standings, championship bonuses, 10-race sponsor contracts, offline progression |
| `js/flavor.js` | Team journal upgrade story lines per series and level |
| `js/acoustics.js` | 2.5D spatial acoustic raytracing (occlusion, reflections, reverb) |
| `js/audio-dsp.js` | Combustion AudioWorklet processor source, procedural noise/venue IR buffers, and WAV bank mixing |
| `js/audio-sfx.js` | Spatial event SFX synthesis for car contacts, wall crashes, and part breaks |
| `js/audio.js` | Web Audio 3D engine: voice graph lifecycle, baked WAV bank loader, Doppler delay, and reverb sends |
| `js/render-env.js` | Regional daylight themes and OSM environment cache (trees, grandstands) |
| `js/render-art.js` | Track art specs (kerbs, runoff, brake boards, pit stalls) and 2D car livery preview/dot helpers |
| `js/track3d-math.js` | Pure-JS 3D elevation/banking profiles, shadow frustum sizing, and track/pit-lane clearance guards |
| `js/cars3d-geom.js` | Shared 3D car materials, cel shading, lofted hull/wing/wheel primitives, and part-shaped debris meshes |
| `js/cars3d-openwheel.js` | Modular 9-slot open-wheel car part registry, part builders, and articulated suspension rig |
| `js/cars3d.js` | Procedural 3D kart, stock/GT/prototype, safety car, and recovery truck builders |
| `js/textures3d.js` | Procedural PBR canvas textures, deterministic PRNG helpers, and animated water shader |
| `js/geo3d.js` | 3D geometry builders: BufferGeometry merging, polygon triangulation, buildings, ribbons, kerbs, and tree crowns |
| `js/scenery3d.js` | OSM scenery, trees, chase-cam backdrop, Monaco harbor, and sightline occluder ghosting |
| `js/models3d.js` | 3D circuit diorama assembler: road surface, pit lane, kerbs/runoff, safety barriers, and track furniture |
| `js/director.js` | TV camera director: scores battles and incidents and picks the shot, with hold times so it doesn't flicker |
| `js/render-fx.js` | 3D race FX system: skidmarks, tire smoke, sparks with glow sprites, debris, shockwave rings, and track spills |
| `js/render-hud.js` | 2D HUD canvas overlay: minimap, position tags, overview LOD dots, pit rings, floaters, and acoustic ray debug |
| `js/render.js` | Live 3D WebGL viewport, sky IBL, dynamic shadows, broadcast/follow/chase camera, and vehicle sync |
| `js/replay.js` | Post-race replay recorder, frame interpolator, incident jumper, and playback bar UI |
| `js/main.js` | Browser shell, `localStorage` save/migration, offline catch-up, animation loop, controls, `#dev` bar |
| `tools/build-html.mjs` | Auto-resolves the ES module graph from `js/main.js` and bundles `redline-standalone.html` |
| `tools/import-osm.mjs` | Overpass API CLI for importing circuit tracks and environment geometry from OpenStreetMap |
| `.github/workflows/pages.yml` | Builds and deploys `redline-standalone.html` to GitHub Pages |

## Scripts and tests

| Command | Purpose |
| --- | --- |
| `npm run build` | Bundle `redline-standalone.html` (`tools/build-html.mjs`) |
| `npm start` | Serve `index.html` locally on port `8000` |
| `npm run check` | Core assertions across economy, skill trees, pit policy, seasons, sponsors, offline catch-up, collisions, and all 18 circuits (`tools/check.mjs`) |
| `node tools/replay-director-test.mjs` | Replay timing, classification, incident navigation and TV shot selection |
| `node tools/physics-unit-test.mjs` | Unit tests for vehicle dynamics, tires, and OBB collisions |
| `node tools/force-physics-test.mjs` | Integration tests for force physics, drivable pit lane, and track completion |
| `npm run pacing:test` | Lap time, sector event, and `isExciting` auto-slow checks (`tools/pacing-test.mjs`) |
| `npm run geo:test` | Real-meter track widths, spline smoothing, and car scale checks (`tools/geometry-scale-test.mjs`) |
| `npm run render:test` | Environment, track materials, headlight beams and caution panels across 18 circuits |
| `npm run acoustics:test` | Spatial audio, WAV loading, connected nodes, automation rates and shift cuts. The mock graph cannot measure hardware underruns. |
| `npm run osm:test` | OSM way filtering, loop stitching, and environment pruning tests (`tools/osm-test.mjs`) |
| `npm test` | Regression suite including 45 seeded races across up to eight workers and a deterministic fingerprint |
| `npm run battles` | [Session 0 race baseline](tools/session0-races.jsonl) for GP at half garage progression, seeds 9–11 on Monza, Spa, Monaco and Silverstone. Add `-- monza` to filter. Each pass requires a full car length on both sides of a swap. Repasses count within 20 seconds. `later` and `closeSec` start after the first lap of either car, with close battles under three car lengths. `onTV` counts both cars in the director's focus group at the swap and `setup` requires four continuous seconds of prior coverage. Plans count once per distinct plan observed at 100 ms intervals. |
| `node tools/perf-bench.mjs` | [Session 0 performance baseline](tools/session0-perf.txt) with mock Three/Canvas CPU frame times, estimated draw counts, full-field 100 Hz steps and a separate timed pass through the 400 Hz suspension loop. Use the same hardware and Node version for comparisons. |
| `npm run golden` | Fingerprint of three fixed-seed races; `-- --verify` fails if behaviour changed (use it to prove a refactor is pure; `-- --record` after an intended change) |
| `npm run physics` | Race stats across series: finishing position by garage level, lap time vs target, incidents, and stacked-car samples (`tools/physics.mjs`) |
| `npm run underdog` | Win, podium, top-6, DNF, and safety-car rates by garage completion (`tools/underdog.mjs`) |
| `npm run career` | Simulated career: races and time to max a series garage (`tools/progression.mjs`) |
| `npm run calibrate` | Suggests race purses so each garage takes its target number of races (`tools/calibrate.mjs`) |
| `npm run calibrate:field` | Suggests each series' AI field strength so a half-built garage finishes about P6 (`tools/calibrate-field.mjs`) |

The balance tools share one race harness (`tools/harness.mjs`) that builds the field exactly as the game does. With the force physics a race takes a few seconds to simulate, so they run small samples; expect some noise.

## How the code is organized

- **Pure modules, no DOM:** `data`, `tracks`, `osm-data`, `geometry`, `physics`, `collisions`, `sim`, `sim-ai`, `sim-control`, `skills`, `economy`, `season`, `flavor`, `acoustics`, `director`, `track3d-math`. They run in Node, which is what makes the headless tests and balance tools possible. Keep it that way.
- **Browser modules:** `render-env`, `render-art`, `textures3d`, `geo3d`, `scenery3d`, `models3d`, `cars3d-geom`, `cars3d-openwheel`, `cars3d`, `render-fx`, `render-hud`, `render`, `audio-dsp`, `audio-sfx`, `audio` (rendering/audio only: they read race state, never change it) and `replay`, `main` (state, replay, saving, UI, the loop).
- **Simulation step** (`sim.js` → `sub`): timers → AI thinking (`think`: racing line, attack, defend, avoid) → `paceAndBoosts` → at 20 Hz `planSpeed`, `steer`, `pedals`, `recover`, `pitLane` → `stepCar` (physics, barriers, lap scoring) → car-to-car collisions (`resolve`).
- **Adding content:** a series is a row in `TIERS` (`data.js`) plus a skill tree in `skills.js` and story lines in `flavor.js`; a circuit is an entry in `tracks.js` plus geometry imported with `tools/import-osm.mjs`; an upgrade is a node type in `NODE` (`skills.js`) used by a tree.
- **Balance numbers live in data**: budgets, purses and field strengths in `data.js`, upgrade effects in `skills.js`, prize shares in `economy.js`. Re-run `npm run underdog` / `npm run career` after changing them.
- **Saves** are versioned (`redline-v3`); `main.js` migrates older saves and renamed ids on load.

## Notes

- Circuit layouts and surrounding features use OpenStreetMap data (`© OpenStreetMap contributors`). Real circuit names are used in this prototype; commercial distribution would require licences or renamed circuits.
- All teams, sponsors, and drivers are fictional.
