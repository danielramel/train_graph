# RailGraph flows

Detailed companion to `AGENTS.md` for state, render, save, and calculation paths.

## State and rendering

- `main.js` `createApp(root)` owns a closure `state` of type `AppState` (`WorkspaceState | ErrorState` from `types.js`).
- `WorkspaceState` includes `networkSlug`, `view`, `network`, `selectedTrainGroupId`, `loading`, save status/error, toast, and dialog state. Add new UI state fields in both `createEmptyWorkspaceState` and the `WorkspaceState` typedef. `HomeState` holds the network list, loading/pending flags, and error message.
- Routing is URL-driven: `/` renders the network home page (list, create, duplicate, rename, delete), and `/<slug>?view=infrastructure|timetable|graph|map` opens a network workspace. `parseRoute` validates the slug and view, rejecting invalid routes to the error page. `popstate` reloads the route; switching back to the current network view only patches `view`, while switching networks refetches the network. Renaming a network changes its slug, so its workspace URL changes.
- `renderState` calls `patchRoot(root, renderApp(state))`, then `observeGraphHeight()` and `updateMapSvg()`.
- Event handling is delegated on `root`: `click` (`handleClick`), `change` (`handleChange`), `submit` (`handleSubmit`), plus `document` keydown (Escape, Ctrl/Cmd+S) and backdrop clicks. Controls are identified by `data-action` and data attributes such as `data-station-id`, `data-line`.
- `patchRoot` is keyed; preserve stable keys on rows/inputs so focus, caret, scroll, and uncommitted typing survive renders. Never overwrite the app with `innerHTML`.

## Domain mutation flow

1. A handler calls `updateNetwork((network) => someDomainMutation(network, ...))`.
2. `updateNetwork` runs the transform:
   - If the result is the same reference (`nextNetwork === current.network`), the mutation was rejected: it re-renders and returns `false`. Callers can restore the edited control.
   - Otherwise it updates `selectedTrainGroupId` if the selected group disappeared, calls `persistence.noteNetworkChanged()`, patches workspace state (`network`, selection), broadcasts to other tabs, runs optional `postUpdate`, schedules a debounced save, and returns `true`.
3. `main.js` dialogs typically call a domain mutation on submit and keep dialog state on error.

## Save and sync flow

- `persistence.js` debounces saves by 260 ms (`scheduleSave`), shows `Saving…` immediately, and runs `persistNow` single-flight keyed by the active slug:
  - Calls `saveNetwork(slug, network)` from `api.js`: client-side `validateNetwork` → `PUT /api/networks/:slug` → parse/validate JSON response.
  - On failure: status `Save failed`, error toast, dirty network stays in memory, pending re-save cancelled until the next edit or manual save. Stale saves ignore status updates if the slug changed mid-request.
  - On success: if no edits happened during the save, status `Saved`; if the revision changed mid-save, saves again.
- `server.js` validates on `GET` and `PUT` via `validateNetwork`, stores networks in `networks/<slug>.json` (`slugify(network.name)`), rejects duplicate names on create (`POST /api/networks`, optional `duplicateFrom` for copying), renames/moves slugs on `PATCH /api/networks/:slug`, deletes files on `DELETE /api/networks/:slug`, writes to a temp file and renames atomically, rejects bodies over 2 MB and invalid JSON with 400/413.
- Cross-tab sync uses `BroadcastChannel('railgraph-network-sync')` with `{ slug, network }` messages; only tabs editing the same slug apply remote updates and increment revision. Save failures are never marked saved.
- Ctrl/Cmd+S calls `persistence.persistNow()`.

## Timetable calculation flow

1. `runningTime.js`: `calculateTravelTimeSeconds` splits a section into `stops + 1` equal segments, applies acceleration/cruise/deceleration physics (with optional moving start/end) and 30 s dwell per intermediate stop; `calculateSectionRunningTime` converts to whole minutes with a 1-minute minimum.
2. `domain.js` route/timetable helpers (`estimateSectionRunningTimeDetails`, `getRouteBaseRunDetails`, `allocateBaseRuns`, `getStopFlags`) derive per-section base run minutes and allocate running time between stops.
3. `recalculateTimetable(timetable, startIndex, baseRuns)` normalizes dwell/stops/reserve/sectionStops, keeps earlier rows before `startIndex`, and computes each `arrival` as previous arrival + previous dwell + run.
4. `recalculateTrainTimetable(network, train, rows, startIndex)` is the single entry point; it resolves route geometry, train dynamics, base runs, and delegates to `recalculateTimetable`. Domain mutations call it when timing/route/stop data changes; `schema.js` calls it on validation.
5. `updateSection` recalculates all train groups only when `distanceKm` or `speedKmh` changes. `updateTimetableRow` recalculates from the edited row index onward. `updateStation` only re-syncs section line intersections (no timing change).

## Graph and map rendering

- `updateGraphSvg` in `main.js` renders the train graph into `#train-chart` using `buildTrainGraph(network, referenceRoute, expandedServices, { height })`.
- It reuses the previous SVG unless the SVG element, network reference, reference train group ID, or measured container height changed. Height is measured from `.chart-wrap` and observed with a `ResizeObserver`.
- `updateMapSvg` renders `#network-map` using `buildNetworkMap(network, { mode, focusLine })` and caches by SVG element + network reference + map mode + focused line. The map toolbar selects between the baseline row map and seven duplicate-station strategies (`MAP_MODES` in `networkMap.js`), defaulting to the single-canonical-node map, including a duplicate-name audit (`findDuplicateStations`).
- `view.js` includes empty SVG containers and controls; graph/map builders in `graph.js`/`networkMap.js` return `{ width, height, viewBox, markup }` and are pure.

## Validation boundary

- `schema.js` `validateNetwork` checks the full shape, throws descriptive `Error`s on invalid input, and returns a normalized copy: trimmed strings, normalized line arrays, derived section lines, validated routes/timetables, and recomputed canonical timetables.
- It is called by `server.js` (GET/PUT), `api.js` (fetch/save), so invalid persisted data cannot enter the UI, and client edits are normalized before persisting.
