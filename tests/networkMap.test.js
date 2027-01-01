import assert from 'node:assert/strict';
import test from 'node:test';
import { MAP_MODES, buildNetworkMap, findDuplicateStations, orderLineKeys } from '../public/src/networkMap.js';

/**
 * Count shared stations whose two line rows are adjacent in the order.
 * @param {string[]} order
 * @param {Record<string, string[]>} sharedStations
 */
const adjacentSharedStationCount = (order, sharedStations) => {
  let count = 0;
  for (const lines of Object.values(sharedStations)) {
    for (const left of lines) {
      for (const right of lines) {
        if (left >= right) continue;
        if (Math.abs(order.indexOf(left) - order.indexOf(right)) === 1) count += 1;
      }
    }
  }
  return count;
};

test('orderLineKeys maximizes shared stations on adjacent line rows', () => {
  const sharedStations = {
    a: ['1', '3'],
    b: ['3', '4'],
    c: ['4', '2'],
  };
  const membership = new Map([
    ['a', new Set(['1', '3'])],
    ['b', new Set(['3', '4'])],
    ['c', new Set(['4', '2'])],
    ['d', new Set(['1'])],
    ['e', new Set(['2'])],
  ]);
  const order = orderLineKeys(['1', '2', '3', '4'], membership);
  assert.equal(adjacentSharedStationCount(order, sharedStations), 3);
  assert.notDeepEqual(order, ['1', '2', '3', '4']);
});

test('orderLineKeys prefers the line pair with more shared stations next to each other', () => {
  const sharedStations = {
    a: ['1', '3'],
    b: ['1', '3'],
    c: ['1', '2'],
  };
  const membership = new Map([
    ['a', new Set(['1', '3'])],
    ['b', new Set(['1', '3'])],
    ['c', new Set(['1', '2'])],
  ]);
  const order = orderLineKeys(['1', '2', '3'], membership);
  assert.equal(adjacentSharedStationCount(order, sharedStations), 3);
  assert.ok(order[0] === '1' || order[1] === '1');
});

test('orderLineKeys keeps the default line order when no stations are shared', () => {
  const membership = new Map([
    ['a', new Set(['1'])],
    ['b', new Set(['2'])],
    ['c', new Set(['10'])],
  ]);
  assert.deepEqual(orderLineKeys(['1', '2', '10'], membership), ['1', '2', '10']);
});

test('buildNetworkMap defaults to a single canonical node per station', () => {
  const network = {
    name: 'Duplicate connections',
    stations: [
      { id: 'a', name: 'Alpha', tracks: 2, lines: ['1', '2'] },
      { id: 'b', name: 'Beta', tracks: 2, lines: ['1', '2'] },
    ],
    sections: [
      { id: 'ab', fromStationId: 'a', toStationId: 'b', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['1'] },
    ],
    trainGroups: [],
  };
  const map = buildNetworkMap(network);
  assert.doesNotMatch(map.markup, /Transfer/);
  assert.equal((map.markup.match(/<title>Alpha · /g) ?? []).length, 1);
  const connections = map.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? [];
  assert.equal(connections.length, 1);

  const baseline = buildNetworkMap(network, { mode: 'current' });
  assert.equal((baseline.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? []).length, 4);
});

test('buildNetworkMap only lists stations without lines in the Unassigned row', () => {
  const network = {
    name: 'Unassigned stations',
    stations: [
      { id: 'a', name: 'Alpha', tracks: 2, lines: ['1'] },
      { id: 'b', name: 'Beta', tracks: 2, lines: [] },
      { id: 'c', name: 'Gamma', tracks: 2, lines: ['2'] },
    ],
    sections: [
      { id: 'ab', fromStationId: 'a', toStationId: 'b', distanceKm: 10, speedKmh: 100, tracks: 2, lines: [] },
      { id: 'ac', fromStationId: 'a', toStationId: 'c', distanceKm: 10, speedKmh: 100, tracks: 2, lines: [] },
    ],
    trainGroups: [],
  };
  const map = buildNetworkMap(network);
  assert.match(map.markup, /<title>Unassigned stations<\/title>/);
  assert.equal((map.markup.match(/>Alpha</g) ?? []).length, 1);
  assert.equal((map.markup.match(/>Beta</g) ?? []).length, 1);
  assert.equal((map.markup.match(/>Gamma</g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Alpha ↔ Gamma[^<]*<\/title><line /g) ?? []).length, 1);
});

test('buildNetworkMap omits the Unassigned row when every station has a line', () => {
  const network = {
    name: 'No unassigned stations',
    stations: [
      { id: 'a', name: 'Alpha', tracks: 2, lines: ['1'] },
      { id: 'c', name: 'Gamma', tracks: 2, lines: ['2'] },
    ],
    sections: [
      { id: 'ac', fromStationId: 'a', toStationId: 'c', distanceKm: 10, speedKmh: 100, tracks: 2, lines: [] },
    ],
    trainGroups: [],
  };
  const map = buildNetworkMap(network);
  assert.doesNotMatch(map.markup, /Unassigned/);
  assert.equal((map.markup.match(/<title>Alpha ↔ Gamma[^<]*<\/title><line /g) ?? []).length, 1);
});

test('buildNetworkMap orders line rows by shared stations instead of line number', () => {
  const network = {
    name: 'Map ordering',
    stations: [
      { id: 'a', name: 'Alpha', tracks: 2, lines: ['1'] },
      { id: 'ab', name: 'Shared 1-3', tracks: 2, lines: ['1', '3'] },
      { id: 'bc', name: 'Shared 3-4', tracks: 2, lines: ['3', '4'] },
      { id: 'cd', name: 'Shared 4-2', tracks: 2, lines: ['4', '2'] },
      { id: 'd', name: 'Delta', tracks: 2, lines: ['2'] },
    ],
    sections: [
      { id: 's1', fromStationId: 'a', toStationId: 'ab', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['1'] },
      { id: 's2', fromStationId: 'ab', toStationId: 'bc', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['3'] },
      { id: 's3', fromStationId: 'bc', toStationId: 'cd', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['4'] },
      { id: 's4', fromStationId: 'cd', toStationId: 'd', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['2'] },
    ],
    trainGroups: [],
  };
  const map = buildNetworkMap(network);
  const order = [...map.markup.matchAll(/<title>Line ([^<]+)<\/title>/g)]
    .map((match) => match[1])
    .filter((line) => line !== undefined);
  assert.equal(order.length, 4);
  const sharedStations = {
    a: ['1', '3'],
    b: ['3', '4'],
    c: ['4', '2'],
  };
  assert.equal(adjacentSharedStationCount(order, sharedStations), 3);
});

const sharedNetwork = () => ({
  name: 'Shared stations',
  stations: [
    { id: 'a', name: 'Alpha', tracks: 2, lines: ['1', '2'] },
    { id: 'b', name: 'Beta', tracks: 2, lines: ['1', '2'] },
    { id: 'c', name: 'Gamma', tracks: 2, lines: ['2'] },
  ],
  sections: [
    { id: 'ab', fromStationId: 'a', toStationId: 'b', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['1'] },
    { id: 'bc', fromStationId: 'b', toStationId: 'c', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['2'] },
  ],
  trainGroups: [],
});

test('MAP_MODES exposes the baseline and all seven duplicate-station strategies', () => {
  assert.deepEqual(
    MAP_MODES.map((mode) => mode.id),
    [
      'current',
      'single-label',
      'transfer-columns',
      'owning-edges',
      'canonical-node',
      'topology',
      'line-filter',
      'duplicate-audit',
    ],
  );
});

test('single-label keeps duplicate nodes but renders the station name once', () => {
  const network = sharedNetwork();
  const baseline = buildNetworkMap(network, { mode: 'current' });
  const map = buildNetworkMap(network, { mode: 'single-label' });
  assert.equal((baseline.markup.match(/>Alpha</g) ?? []).length, 2);
  assert.equal((map.markup.match(/>Alpha</g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Alpha · /g) ?? []).length, 2);
  assert.equal((map.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? []).length, 4);
});

test('transfer-columns aligns shared copies and draws transfer links', () => {
  const map = buildNetworkMap(sharedNetwork(), { mode: 'transfer-columns' });
  const alphaXs = [...map.markup.matchAll(/<g><title>Alpha · [^<]+<\/title><circle cx="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.equal(alphaXs.length, 2);
  assert.equal(new Set(alphaXs).size, 1);
  assert.equal((map.markup.match(/>Alpha</g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Transfer: Alpha<\/title>/g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Transfer: Beta<\/title>/g) ?? []).length, 1);
});

test('owning-edges draws sections only on their owning rows and links transfers', () => {
  const map = buildNetworkMap(sharedNetwork(), { mode: 'owning-edges' });
  assert.equal((map.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Beta ↔ Gamma[^<]*<\/title><line /g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Transfer: /g) ?? []).length, 2);
});

test('canonical-node renders each station node once and routes sections to it', () => {
  const map = buildNetworkMap(sharedNetwork(), { mode: 'canonical-node' });
  assert.equal((map.markup.match(/<title>Alpha · /g) ?? []).length, 1);
  assert.equal((map.markup.match(/>Alpha</g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Transfer: /g) ?? []).length, 0);
});

test('topology renders one node per station without line rows', () => {
  const map = buildNetworkMap(sharedNetwork(), { mode: 'topology' });
  assert.equal((map.markup.match(/<title>Alpha · /g) ?? []).length, 1);
  assert.equal((map.markup.match(/>Alpha</g) ?? []).length, 1);
  assert.equal((map.markup.match(/<title>Alpha ↔ Beta[^<]*<\/title><line /g) ?? []).length, 1);
  assert.doesNotMatch(map.markup, /<title>Line /);
  assert.equal(map.viewBox, `0 0 ${map.width} ${map.height}`);
});

test('line-filter highlights the selected line and dims the other rows', () => {
  const map = buildNetworkMap(sharedNetwork(), { mode: 'line-filter', focusLine: '1' });
  assert.match(map.markup, /<g><title>Line 1<\/title>/);
  assert.match(map.markup, /<g opacity="0\.25"><title>Line 2<\/title>/);
  assert.match(map.markup, /opacity="0\.14"/);
  assert.match(map.markup, /opacity="0\.25"><title>Alpha · /);
});

test('duplicate-audit flags same-name station records and reports clean networks', () => {
  const duplicateNetwork = {
    name: 'Duplicate station names',
    stations: [
      { id: 'a', name: ' Alpha ', tracks: 2, lines: ['1'] },
      { id: 'b', name: 'alpha', tracks: 2, lines: ['1'] },
    ],
    sections: [
      { id: 'ab', fromStationId: 'a', toStationId: 'b', distanceKm: 10, speedKmh: 100, tracks: 2, lines: ['1'] },
    ],
    trainGroups: [],
  };
  const map = buildNetworkMap(duplicateNetwork, { mode: 'duplicate-audit' });
  assert.match(map.markup, /Duplicate station audit · 1 duplicate name group/);
  assert.match(map.markup, /&quot;Alpha&quot; × 2|"Alpha" × 2/);
  assert.equal((map.markup.match(/duplicate station name/g) ?? []).length, 2);
  assert.equal((map.markup.match(/stroke="#c94b4b"/g) ?? []).length, 2);
  assert.equal(findDuplicateStations(duplicateNetwork)[0]?.stations.length, 2);

  const clean = buildNetworkMap(sharedNetwork(), { mode: 'duplicate-audit' });
  assert.match(clean.markup, /Duplicate station audit · 0 duplicate name groups/);
  assert.match(clean.markup, /No duplicate station names found\./);
  assert.equal(findDuplicateStations(sharedNetwork()).length, 0);
});
