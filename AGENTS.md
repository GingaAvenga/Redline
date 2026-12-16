# Redline Workspace Rules

## Rebuild standalone HTML after every change

- After every code or asset change that affects the game (`js/`, `index.html`, `assets/audio/`, or `tools/build-html.mjs`), run `npm run build` (`node tools/build-html.mjs`) before finishing so `redline-standalone.html` is up to date for user testing.

## Commit completed changes

- After verification tests and `npm run build` pass, verify `git branch --show-current`, stage only the files changed for the current task, and create a concise commit before finishing. Do not push unless the user asks.
