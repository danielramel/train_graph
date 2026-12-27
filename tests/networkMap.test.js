import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNetworkMap, orderLineKeys } from '../public/src/networkMap.js';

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
