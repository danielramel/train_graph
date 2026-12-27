---
name: add-ui-control
description: Add or change a UI control in the RailGraph browser app across view.js, main.js, state types, and styling.
---

# Add or change a UI control

Use this when the user asks for a new button, form field, menu item, dialog, or other interactive control in the browser UI.

## Steps

1. Identify which view the control belongs to (`infrastructure`, `timetable`, `graph`, `map`) and read its renderer in `public/src/view.js`.
2. Add the markup and `data-action` (or form `name`/`data-*` attributes) in `view.js`. Keep keys/identifiers stable; `dom.js` patches keyed nodes to preserve focus, caret, scroll, and uncommitted typing.
3. Add the new UI state fields (if any) in BOTH:
   - `createEmptyWorkspaceState` in `public/src/main.js`
   - `WorkspaceState` typedef in `public/src/types.js`
4. Wire behavior through the existing delegated handlers in `public/src/main.js`:
   - `handleClick` for buttons/links (`[data-action]`)
   - `handleChange` for inputs/selects
   - `handleSubmit` for forms/dialogs
   - Close/reset dialog state with the existing `close*DialogState` helpers.
5. If the control mutates the network, implement the mutation in `public/src/domain.js` (guards return the original network reference on invalid input) and call it via `updateNetwork(...)` in `main.js`. Check the boolean return value if follow-up UI work depends on success; on `false`, restore the edited control.
6. If the mutation changes timing/route/stops, recalculate via `recalculateTrainTimetable` — never duplicate timetable arithmetic.
7. Add or update styles in `public/style.css` if needed.
8. For pure behavior added to `domain.js`/`schema.js`/`runningTime.js`, add tests in `tests/*.test.js` using `node:test` + `node:assert/strict`. Do not add DOM/e2e tests or dependencies.
9. Never set `root.innerHTML`; all renders go through `patchRoot(root, renderApp(state))`.

## Verification

- Run `npm run verify` (`check` + `lint` + `test`).
- Because browser modules are not unit-tested, do a manual sanity pass with `npm run dev` if you can, or at least trace the new action through `view.js` → `main.js` → `domain.js` → `schema.js` and `docs/flows.md`.
