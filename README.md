# Redline

An idle motorsport management game. Run a team from the local kart club up through branching careers in open-wheel, IndyCar, stock car and sports car racing: tune the car, manage tires, call pit stops and climb the series ladder, with races that keep running while the game is closed.

**Status:** early prototype (v0.5). Plain HTML, CSS and JavaScript modules, no build step.

## Running it

ES modules don't load from `file://`, so serve the folder locally:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Any static file server works (`npx serve`, VS Code Live Server, …).

## Project layout

| Path | What it holds |
| --- | --- |
| `index.html` | Page structure and styles |
| `js/data.js` | Content: series tiers, career branches, upgrades, liveries, driver names |
| `js/tracks.js` | Circuit layouts (hand-traced control points, generated ovals) |
| `js/geometry.js` | Track geometry: evenly sampled centreline, minimum-curvature racing line, corner speed profile |
| `js/skills.js` | Per-series skill trees (Car / Driver / Team operations), series systems and the promotion check |
| `js/flavor.js` | Story line for every level of every upgrade in every series |
| `js/economy.js` | Series budgets, upgrade prices and position-weighted prize money |
| `js/sim.js` | Race physics: hitboxes, racing line, overtaking, side-by-side awareness, slipstream, DRS / Overtake Mode / push-to-pass / hybrid / fuel, tire wear, pit stops, incidents. Pure logic, no DOM |
| `js/render.js` | Canvas drawing: circuits and top-down car art |
| `js/main.js` | Game shell: economy, saving, offline progress, race lifecycle, UI |
| `tools/physics.mjs` | Headless physics and balance check: overlaps, incidents, rookie vs maxed-out finishing positions |
| `tools/underdog.mjs` | Win / podium / DNF odds and safety cars per race for rookie, half, 75% and fully built garages |
| `tools/progression.mjs` | Simulated career: races and hours to fully build a series' garage, buying the cheapest upgrade after each race |
| `tools/calibrate.mjs` | Finds each series' race purse so its garage takes the target time to build |

The simulation is kept separate from rendering and UI on purpose, so it can be balanced and tested headlessly, and so the presentation layer can change later (e.g. a desktop wrapper for Steam) without touching game rules.

## Balance testing

```sh
node tools/physics.mjs
```

Runs races across several series and prints average finishing position for a rookie, half-built and fully built car, lap times, incident rates and any frames where two cars overlapped (should be 0).

Open the game with `#dev` on the URL for a developer panel (cash, fame, 4× and 16× sim speed).

## Progression rules

- Each series has its own garage; nothing carries over except the bank, fame and team identity.
- Stepping up needs **both** enough fame earned in the feeder series **and** that series' garage fully built.
- Garage budgets are real-world scale: about $40K for club karting, $450K for Formula 4 or GT4, $2.8M for Formula 2, $7.5M for IndyCar, $20M for the Cup Series, $90M for Hypercar and $140M for Grand Prix. Each level costs 1.6× the one before.
- Most prize money depends on where you finish (the winner earns five times P10); a fifth is paid per lap.
- Target time to build a garage (`tools/calibrate.mjs`): about 1.5 hours of active play in karting, 2 hours one step up, 2.5, 3 and 3.5 hours higher up, plus offline progress.
- The AI field is graded from front-runners to backmarkers, so each upgrade moves you past roughly one car. Target odds (`tools/underdog.mjs`): rookie about P9; half-built garage about P6 with a podium roughly one race in ten; 75% about P3 and wins 13-19%; fully built about P2 and wins 30-45%.

## Roadmap

- Rally discipline (stage-based, time-trial format)
- Multi-class traffic in endurance races, cautions and restarts in stock cars
- More accurate circuit layouts from real coordinate data
- Save versioning and migration, big-number support
- Settings, controller input, achievements
- Desktop build for Steam (Electron + Steamworks)

## Notes

- Real circuit names are used in the prototype. They may be trademarks; a commercial release would need licences or renamed circuits.
- All teams and drivers are fictional.
