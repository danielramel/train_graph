---
name: change-domain-mutation
description: Add or modify a pure network mutation or calculation in RailGraph's domain layer with guards, timetable recalculation, and tests.
---

# Add or change a domain mutation

Use this when the user asks to change infrastructure, route, train group, or timetable behavior in `public/src/domain.js`.

## Rules

- Domain functions are pure: return a new network object on success, and return the original network object reference on invalid input/patches.
- Exceptions: `addTrainGroup` throws `TypeError`/`RangeError` for invalid input; invalid `parseTime` inputs throw. Preserve these contracts.
- All timetable arithmetic goes through `recalculateTrainTimetable` in `domain.js`; do not duplicate running-time or timetable logic.
- Keep `schema.js` compatible: any persisted-shape change needs validation/normalization updates there too.
- Section `lines` are always derived from the common lines of both endpoint stations (`getCommonLineNumbers`).
- Preserve unique IDs, valid simple routes, and the timetable shape (one row per route station, first/last row rules).

## Steps

1. Read the relevant functions in `public/src/domain.js` and the data types in `public/src/types.js`; check `docs/flows.md` for the mutation/recalculation flows.
2. Implement or modify the exported function:
   - Validate inputs first with helpers from `public/src/validation.js` / `public/src/constants.js` / `parseTime`.
   - Return the original `network` reference on rejection.
   - Update section lines when station lines change.
   - Call `recalculateTrainTimetable` when distance, speed, dynamics, route, stops, dwell, reserve, section stops, or departure changes.
3. If the UI needs new state/action wiring, update `public/src/view.js` and `public/src/main.js` per the `add-ui-control` skill.
4. Add behavior-focused tests to `tests/domain.test.js` (and `tests/schema.test.js` if the persisted shape changed) using `node:test` and `node:assert/strict`:
   - invalid input returns the same reference (or throws where documented);
   - valid mutation updates fields and cascades as expected;
   - timetable rows remain canonical and downstream arrivals recalculate;
   - schema validation still accepts/rejects as expected.
5. Do not edit `network.json` to test; construct small networks in tests with `addStation`/`addSection`/`addTrainGroup`.

## Verification

- Run `npm run verify` (`check` + `lint` + `test`).
- Never weaken, skip, or delete a failing test just to pass; fix the behavior or explain why the expectation was wrong.
