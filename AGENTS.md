# RailGraph Agent Guide

## Project Rules

- Verify changes with `npm run verify` (type-check + lint + tests).
- Tests live in `tests/*.test.js` and use the built-in `node:test` and `node:assert/strict`.
- Test only pure, Node-importable modules: `domain.js`, `runningTime.js`, `schema.js`, `validation.js`, `utils.js`, `networkMap.js` calculations. Do NOT add browser/DOM/e2e tests or any testing framework/dependency unless explicitly requested.
- Never weaken, skip, or delete a failing test just to make the suite pass. If an expectation is genuinely wrong, fix it based on the documented behavior and explain why.
- Do NOT edit `networks/*.json` by hand unless the user explicitly asks for a persisted-data change. Prefer domain logic/tests, or use the `add-line-network` skill.
- Render through `patchRoot(root, renderApp(state))`; never replace `#app` with `root.innerHTML`.
- Save failures keep the dirty network in memory and set the status to `Save failed`; do not mark a failed save as saved.

## Commands

- `npm run verify` — run `check`, `lint`, and `test` (use before finishing any change)
- `npm run check` — strict JavaScript type checking via `tsc --noEmit` with JSDoc types
- `npm run lint` — ESLint over the repository
- `npm test` — run the pure-module test suite via `node --test`
- `npm run dev` — start the server with Node watch mode (`PORT=3001` to use another port)
- `npm start` — start the server on port 3000
- Ad-hoc checks: pure modules have no DOM imports, so you can run them directly with `node --input-type=module -e "import { ... } from './public/src/domain.js'; ..."`.

## Architecture

- `server.js` — static/SPA server, network list/create/duplicate (`GET`/`POST /api/networks`) and per-network (`GET`/`PUT`/`PATCH`/`DELETE /api/networks/:slug`; `PATCH` renames and moves the slug file), `validateNetwork` at the API boundary, atomic temp-file + rename persistence into `networks/<slug>.json`.
- `public/src/api.js` — `fetchNetworks` / `createNetwork` / `renameNetwork` / `deleteNetwork` / `fetchNetwork(slug)` / `saveNetwork(slug, network)`; validates responses with `validateNetwork`.
- `public/src/main.js` — browser controller (`createApp`): routing via `/` (network home) and `/<slug>?view=infrastructure|timetable|graph|map`, closure state, delegated `click`/`change`/`submit` handlers, `updateNetwork` mutation wrapper, SVG rendering/caching.
- `public/src/persistence.js` — 260 ms save debounce, single-flight save queue, slug-scoped cross-tab sync via `BroadcastChannel('railgraph-network-sync')`.
- `public/src/domain.js` — pure network calculations, route/timetable logic, and network mutations. See exported function index below.
- `public/src/runningTime.js` — running-time physics and section timing.
- `public/src/schema.js` — authoritative persisted/API validation and normalization; recomputes canonical timetables via `recalculateTrainTimetable`.
- `public/src/view.js` — pure HTML template renderers.
- `public/src/dom.js` — keyed DOM patching (`patchRoot`) used by `main.js`.
- `public/src/graph.js` — SVG train graph builder.
- `public/src/networkMap.js` — SVG network map builder and network map calculations.
- `public/src/validation.js`, `constants.js`, `utils.js`, `types.js` — shared guards, limits, helpers, and JSDoc types.
- `docs/flows.md` — detailed state, render, save, and timetable flows.
- `tests/` — pure-module tests (see `docs/flows.md` and "Testing").

### `domain.js` export map

- Routing/geometry: `getPathGeometry`, `getRouteGeometry`, `getRouteContinuations`, `findRouteBetweenStations`, `trimRoute`, `reversePath`, `getTrainRouteStations`, `getRouteTrainGroups`.
- Running time/timetable: `recalculateTimetable`, `recalculateTrainTimetable` (single source of truth), `createEstimatedTimetable`, `projectTimetableRows`, `projectServiceOnRoute`, `expandTrainGroups`, `calculateTimetableSummary`.
- Infrastructure mutations: `addStation`, `addSection`, `addStationWithSection`, `deleteLine`, `deleteStation`, `deleteSection`, `updateStation`, `updateSection`, `calculateInfrastructureStats`.
- Train mutations: `addTrainGroup`, `updateTrainGroup`, `deleteTrainGroup`, `setTrainRoute`, `updateTrainRoute`, `reverseTrain`, `updateTrainDeparture`, `updateTimetableRow`.

## Data Model

`Network` in `public/src/types.js`:

- `stations`: `{ id, name, tracks, lines }`
- `sections`: `{ id, fromStationId, toStationId, distanceKm, speedKmh, tracks, lines }`
- `trainGroups`: `{ id, name, route, serviceCount, intervalMinutes, acceleration, deceleration, timetable }`
- `route`: ordered `PathLeg[]` of `{ sectionId, fromStationId, toStationId }`
- `timetable`: one `TimetableRow` (`{ arrival, reserveTime, dwell, stops, sectionStops }`) per station on the route.

## Invariants and conventions

- Every saved network lives in `networks/<slug>.json`, where `<slug>` is `slugify(network.name)`; duplicate names/slugs are rejected. A network may start with zero stations (`stations: []`).
- Station IDs and section IDs are unique within their collections and must not collide with each other on creation; train group IDs are unique.
- Sections connect two distinct existing stations, have positive `distanceKm` and `speedKmh`, and `tracks` in 1–4. No duplicate section between the same unordered station pair.
- `section.lines` is always derived as the intersection of its endpoint stations' `lines` (normalized: trimmed, deduped, order preserved). `updateStation` re-syncs section lines.
- Routes are simple paths with at least one leg; each leg references an existing section with matching endpoints, and consecutive legs connect.
- A train group's timetable always has `route.length + 1` rows (one per station). First and last rows have `dwell: 0`; first row has `reserveTime: 0` and `sectionStops: 0`. `reserveTime`, `dwell`, `sectionStops` are non-negative integers; `stops` is boolean; `dwell > 0` implies `stops: true`.
- `serviceCount` is 1–100, `intervalMinutes` is 1–1440, acceleration/deceleration are >= 0.1 m/s².
- All timetable arithmetic goes through `recalculateTrainTimetable` in `domain.js`; do not duplicate running-time/timetable logic.
- `schema.js` is the authoritative boundary for persisted data and recomputes canonical timetables on load/save.
- Most domain mutations reject invalid patches by returning the existing network object reference (same `===`) so the UI can restore the edited control. `addTrainGroup` and invalid `parseTime` inputs throw instead; preserve those contracts.
- `main.js` uses `updateNetwork(transform)`: it detects rejection by reference equality, broadcasts, posts updates, and schedules a save. Check the return value before doing follow-up UI work.
- `updateGraphSvg`/`updateMapSvg` in `main.js` are the only writers of graph/map SVG markup. They cache by SVG element + network reference (graph also by reference train group and measured height).
- Save failures keep the dirty network in memory and show `Save failed`; never mark a failed save as saved.

## Where to make changes

- New UI control: renderer + `data-action`/form fields in `view.js`, handler in `main.js` (`handleClick` / `handleChange` / `handleSubmit`), state fields in `createEmptyWorkspaceState` + `types.js` `WorkspaceState`, styling in `public/style.css`.
- New domain mutation: export in `domain.js` with guards returning the original network on invalid input, recalculate timetables when timing changes, keep schema compatible, add pure tests in `tests/`.
- Persisted shape change: update `types.js`, `schema.js` validation/normalization, fixtures/tests, and consider migration expectations at the API boundary.
- Running time / timetable behavior: `runningTime.js` + `domain.js`; add/update tests in `tests/runningTime.test.js` / `tests/domain.test.js`.
- Graph/map rendering: `graph.js` / `networkMap.js` (pure SVG builders); container sizing/caching in `main.js`.

## Testing

- Run `npm test` or `npm run verify`.
- Prefer behavior/invariant tests over snapshots: physics properties, timetable recalculation, schema rejection/normalization, mutation guards, route deletion cascades.
- Browser modules (`main.js`, `view.js`, `dom.js`, `persistence.js`, `api.js`) are not currently unit-tested; verify manual UI behavior when changing them.
