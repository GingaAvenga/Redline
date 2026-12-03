# Redline

An idle motorsport management game. Run a team from the local kart club up through branching careers in open-wheel, IndyCar, stock car and sports car racing: tune the car, manage tires, call pit stops and climb the series ladder, with races that keep running while the game is closed.

**Status:** early prototype (v0.2). Plain HTML, CSS and JavaScript modules, no build step.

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
| `js/sim.js` | Race simulation: pace, tire wear, pit stops, AI strategy, incidents. Pure logic, no DOM |
| `js/render.js` | Canvas drawing: circuits and top-down car art |
| `js/main.js` | Game shell: economy, saving, offline progress, race lifecycle, UI |
| `tools/simtest.mjs` | Headless balance test: runs hundreds of races per strategy |

The simulation is kept separate from rendering and UI on purpose, so it can be balanced and tested headlessly, and so the presentation layer can change later (e.g. a desktop wrapper for Steam) without touching game rules.

## Balance testing

```sh
node tools/simtest.mjs
```

Prints average finishing position, pit stops and incident rates for several driving and pit strategies.

## Roadmap

- Rally discipline (stage-based, time-trial format)
- Skill trees: drivers, team operations, car setup
- More accurate circuit layouts from real coordinate data
- Save versioning and migration, big-number support
- Settings, controller input, achievements
- Desktop build for Steam (Electron + Steamworks)

## Notes

- Real circuit names are used in the prototype. They may be trademarks; a commercial release would need licences or renamed circuits.
- All teams and drivers are fictional.
