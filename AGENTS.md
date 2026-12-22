# Project Rules

- Do NOT write, create, or modify any unit, integration, or e2e test files.
- Do NOT install testing frameworks or test runners.
- To verify changes, only run type-checking, linting, or a quick build check (e.g., `npm run build` / `tsc --noEmit`).

# Commands

- `npm run dev` — start the server with Node watch mode (`PORT=3001` to use another port)
- `npm start` — start the server on port 3000
- `npm run check` — strict JavaScript type checking via `tsc --noEmit` with JSDoc types
- `npm run lint` — ESLint over the repository
- Verify changes with `npm run check` and `npm run lint`.

# Architecture

- `server.js` — static file server, `/api/lines` endpoints, atomic JSON persistence.
- `public/src/main.js` — browser controller: routing, state, save queue, event delegation, graph sizing.
- `public/src/domain.js` — pure domain calculations and project mutations. Invalid mutations return the original project object.
- `public/src/runningTime.js` — running-time physics and section calculations.
- `public/src/schema.js` — persisted/API data validation, legacy migration, and canonical normalization.
- `public/src/view.js` — pure HTML template renderers.
- `public/src/dom.js` — keyed DOM patching used by `main.js`.
- `public/src/graph.js` — SVG train graph builder.
- `public/src/validation.js`, `constants.js`, `utils.js`, `types.js` — shared guards, constants, helpers, and JSDoc types.

# Invariants and conventions

- Stations are ordered by distance, start at distance 0, have at least 2 entries, and end with speed 0.
- A train group's timetable always has one row per station on its route.
- All timetable arithmetic goes through `recalculateTrainTimetable` in `domain.js`; do not duplicate running-time/timetable logic.
- `schema.js` is the authoritative boundary for persisted data and recomputes canonical timetables on load/save.
- Domain mutation guards reject invalid patches by returning the existing project reference so the UI can restore the edited control.
- Render through `patchRoot(root, renderApp(state))`; never replace the app with `root.innerHTML`. Nodes are keyed so focus, caret, scroll state, and uncommitted typing survive save-status and toast updates.
- Graph SVG markup is rendered only by `updateGraphSvg` in `main.js`, cached by project reference and measured height.
- Save failures keep the dirty project in memory and set the status to `Save failed`; do not mark a failed save as saved.
