---
name: add-line-network
description: Add a rail line route to the RailGraph network from stations and numeric distances, reusing existing stations.
---

# Add a line to the network

Use this skill when the user supplies a line number, default section speed and track count, followed by station names and numbers representing distances between adjacent stations.

## Required input

Parse these values:

- `line number`: string such as `160`
- `default section speed`: positive km/h, such as `120`
- `default section tracks`: positive track count, such as `2`
- station/number sequence: station names and numeric values; for example:

```text
line 160 speed 120 2 tracks A 5 B 7 C 7 5 2 D 1 9 15 E
```

## Interpretation

- Station names are the text tokens or quoted names between numeric distance values.
- Station names may contain spaces. Ask the user to disambiguate or quote station names if a name is ambiguous.
- Station tracks default to `4` for every newly added station.
- New stations belong to the supplied line number.
- Existing stations should be reused and the supplied line should be added to their `lines` array if absent.
- Do not change an existing station's `tracks` value.
- Every section uses the supplied default `speedKmh` and `tracks` values.
- A section is created only between neighboring station names in the sequence.
- The section distance is the sum of the numeric values between those two neighboring stations.
- The example above creates:
  - A–B: `5 km`
  - B–C: `7 km`
  - C–D: `7 + 5 + 2 = 14 km`
  - D–E: `1 + 9 + 15 = 25 km`

## Existing-station matching

1. Search `network.json` for an exact station name match (case-insensitive, trim whitespace).
2. If no exact name match exists, search for an exact station ID match derived from the name.
3. Never create a duplicate station merely because the line differs.
4. If two existing stations could match ambiguously, ask the user instead of guessing.

## Implementation

Read `network.json` in the project root and use project conventions (see `AGENTS.md` and `docs/flows.md`).

- Add missing stations with `id`, `name`, `tracks: 4`, and `lines: [lineNumber]`.
- Generate missing station IDs with a stable slug-like ID. Use `createId('station')` conventions only through the browser/domain code if the app is running; for direct persisted JSON edits, derive a unique lowercase, hyphenated ID and ensure it is not used by a station or section.
- Add or update stations in the canonical `stations` array.
- For each adjacent station pair, sum all numbers between their names and round to one decimal place.
- Reuse an existing section when the two endpoints are already connected. Update its `distanceKm`, `speedKmh`, `tracks`, and shared `lines` according to the supplied data only if the user asked to update existing line sections; otherwise preserve existing section values.
- For a missing section, generate a unique section ID, set `lines` to the line numbers shared by both endpoint stations, set `distanceKm`, `speedKmh`, and `tracks`, and set `fromStationId` and `toStationId` using the existing canonical IDs.
- Do not remove any existing station or section.
- Do not duplicate station names or section endpoints.
- Use direct editing only to complete this operation safely. Preserve unrelated network JSON fields and formatting conventions.
- Validate the result by using `npm run verify` (type-check, lint, and pure-module tests). Do not add browser/e2e tests or test dependencies; pure domain/schema tests belong in `tests/*.test.js` with `node:test`.

## Validation before saving

Reject or ask for clarification when:

- the line number is missing or invalid;
- speed or section tracks is missing or invalid;
- there are fewer than two station names;
- a station name has no name-adjacency numbers or has an invalid sequence;
- a derived station ID or section ID conflicts;
- a distance sum is not positive;
- the section and station track limits are outside the app's valid range.

## Questions

Ask concise questions when the parsed input is ambiguous, including a station name that could match multiple existing stations or an existing section whose values conflict with the requested defaults. Otherwise, proceed directly.
