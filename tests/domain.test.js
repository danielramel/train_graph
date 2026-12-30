import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addSection,
  addStation,
  addStationWithSection,
  addTrainGroup,
  deleteLine,
  deleteSection,
  deleteStation,
  deleteTrainGroup,
  expandTrainGroups,
  getPathGeometry,
  getRouteNextChoices,
  recalculateTrainTimetable,
  reverseTrain,
  setTrainRoute,
  updateSection,
  updateStation,
  updateTimetableRow,
  updateTrainDeparture,
  updateTrainGroup,
} from '../public/src/domain.js';
import { formatTime, parseTime } from '../public/src/utils.js';
import { buildFixtureNetwork, fixtureRoute } from './helpers.js';

test('invalid station and section mutations return the original network reference', () => {
  const network = buildFixtureNetwork();
  assert.equal(addStation(network, { id: 'a', name: 'Duplicate', tracks: 2 }), network);
  assert.equal(addStation(network, { id: 'd', name: 'Bad tracks', tracks: 9 }), network);
  assert.equal(addSection(network, {
    id: 'ba',
    fromStationId: 'b',
    toStationId: 'a',
    distanceKm: 5,
    speedKmh: 100,
    tracks: 2,
  }), network);
  assert.equal(addSection(network, {
    id: 'bd',
    fromStationId: 'b',
    toStationId: 'missing',
    distanceKm: 5,
    speedKmh: 100,
    tracks: 2,
  }), network);
  assert.equal(updateStation(network, 'a', { tracks: 0 }), network);
  assert.equal(updateStation(network, 'a', { name: '   ' }), network);
  assert.equal(updateStation(network, 'missing', { name: 'X' }), network);
  assert.equal(updateSection(network, 'ab', { distanceKm: 0 }), network);
  assert.equal(updateSection(network, 'ab', { speedKmh: 0 }), network);
  assert.equal(updateSection(network, 'missing', { tracks: 1 }), network);
});

test('addStationWithSection creates station and section with shared line numbers', () => {
  const network = buildFixtureNetwork();
  const next = addStationWithSection(network, {
    stationId: 'd',
    stationName: 'Delta',
    stationTracks: 2,
    stationLines: ['1', '2'],
    sectionId: 'cd',
    connectToStationId: 'c',
    distanceKm: 12.34,
    speedKmh: 79.6,
    sectionTracks: 1,
  });
  assert.notEqual(next, network);
  const station = next.stations.find((item) => item.id === 'd');
  const section = next.sections.find((item) => item.id === 'cd');
  assert.equal(station?.name, 'Delta');
  assert.deepEqual(section?.lines, ['1']);
  assert.equal(section?.distanceKm, 12.3);
  assert.equal(section?.speedKmh, 80);
});

test('updateStation re-syncs section lines from endpoint stations', () => {
  const network = buildFixtureNetwork();
  const withLines = updateStation(network, 'b', { lines: ['1', '2'] });
  const next = updateStation(withLines, 'a', { lines: ['2'] });
  assert.deepEqual(next.sections.find((item) => item.id === 'ab')?.lines, ['2']);
  assert.deepEqual(next.sections.find((item) => item.id === 'bc')?.lines, ['1']);

  const noLines = updateStation(network, 'a', { lines: [] });
  assert.deepEqual(noLines.sections.find((item) => item.id === 'ab')?.lines, []);
});

test('updateSection only recalculates timetables when distance or speed changes', () => {
  const network = buildFixtureNetwork();
  const tracksOnly = updateSection(network, 'ab', { tracks: 1 });
  assert.equal(tracksOnly.sections.find((item) => item.id === 'ab')?.tracks, 1);
  assert.equal(tracksOnly.trainGroups, network.trainGroups);

  const faster = updateSection(network, 'ab', { speedKmh: 140 });
  assert.notEqual(faster.trainGroups, network.trainGroups);
  const before = network.trainGroups[0].timetable[2].arrival;
  const after = faster.trainGroups[0].timetable[2].arrival;
  assert.notEqual(after, before);
});

test('deleteLine removes exclusive stations and keeps shared stations on other lines', () => {
  let network = buildFixtureNetwork();
  network = updateStation(network, 'b', { lines: ['1', '2'] });
  network = updateStation(network, 'c', { lines: ['2'] });

  const withoutLine1 = deleteLine(network, '1');
  assert.notEqual(withoutLine1, network);
  assert.deepEqual(withoutLine1.stations.map((item) => item.id), ['b', 'c']);
  assert.deepEqual(withoutLine1.stations.find((item) => item.id === 'b')?.lines, ['2']);
  assert.deepEqual(withoutLine1.sections.map((item) => item.id), ['bc']);
  assert.deepEqual(withoutLine1.sections[0]?.lines, ['2']);
  assert.equal(withoutLine1.trainGroups.length, 1);
  assert.deepEqual(withoutLine1.trainGroups[0].route.map((leg) => leg.sectionId), ['bc']);
  assert.equal(withoutLine1.trainGroups[0].timetable.length, 2);

  const withoutLine2 = deleteLine(network, '2');
  assert.deepEqual(withoutLine2.stations.map((item) => item.id), ['a', 'b']);
  assert.deepEqual(withoutLine2.stations.find((item) => item.id === 'b')?.lines, ['1']);
  assert.deepEqual(withoutLine2.sections.map((item) => item.id), ['ab']);
  assert.deepEqual(withoutLine2.sections[0]?.lines, ['1']);
  assert.deepEqual(withoutLine2.trainGroups[0].route.map((leg) => leg.sectionId), ['ab']);

  assert.equal(deleteLine(network, 'missing'), network);
  assert.equal(deleteLine(network, '   '), network);
  assert.equal(deleteLine(network, ''), network);
});

test('deleteLine removes all stations and sections for a line used everywhere', () => {
  const network = buildFixtureNetwork();
  const next = deleteLine(network, '1');
  assert.deepEqual(next.stations, []);
  assert.deepEqual(next.sections, []);
  assert.deepEqual(next.trainGroups, []);
});

test('deleteSection shortens train routes and deleteStation cascades', () => {
  const network = buildFixtureNetwork();
  const withoutBc = deleteSection(network, 'bc');
  assert.deepEqual(withoutBc.sections.map((item) => item.id), ['ab']);
  assert.equal(withoutBc.trainGroups.length, 1);
  assert.deepEqual(withoutBc.trainGroups[0].route.map((leg) => leg.sectionId), ['ab']);
  assert.equal(withoutBc.trainGroups[0].timetable.length, 2);
  assert.equal(withoutBc.trainGroups[0].timetable[0].arrival, '08:00');
  assert.equal(withoutBc.trainGroups[0].timetable[0].dwell, 0);
  assert.equal(withoutBc.trainGroups[0].timetable[1].dwell, 0);
  assert.equal(withoutBc.trainGroups[0].timetable[1].stops, true);
  assert.equal(withoutBc.trainGroups[0].serviceCount, 3);
  assert.equal(deleteSection(network, 'missing'), network);

  const withoutC = deleteStation(network, 'c');
  assert.deepEqual(withoutC.stations.map((item) => item.id), ['a', 'b']);
  assert.deepEqual(withoutC.sections.map((item) => item.id), ['ab']);
  assert.equal(withoutC.trainGroups.length, 1);
  assert.deepEqual(withoutC.trainGroups[0].route.map((leg) => leg.sectionId), ['ab']);

  const withoutB = deleteStation(network, 'b');
  assert.deepEqual(withoutB.stations.map((item) => item.id), ['a', 'c']);
  assert.deepEqual(withoutB.sections, []);
  assert.equal(withoutB.trainGroups.length, 0);
  assert.equal(deleteStation(network, 'missing'), network);
});

test('deleteSection keeps the longest remaining contiguous route run', () => {
  let network = buildFixtureNetwork();
  network = addStation(network, { id: 'd', name: 'Delta', tracks: 2, lines: ['1'] });
  network = addSection(network, {
    id: 'cd',
    fromStationId: 'c',
    toStationId: 'd',
    distanceKm: 15,
    speedKmh: 100,
    tracks: 2,
  });
  network = setTrainRoute(network, 't1', [
    { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
    { sectionId: 'bc', fromStationId: 'b', toStationId: 'c' },
    { sectionId: 'cd', fromStationId: 'c', toStationId: 'd' },
  ]);

  const withoutCd = deleteSection(network, 'cd');
  assert.deepEqual(withoutCd.trainGroups[0].route.map((leg) => leg.sectionId), ['ab', 'bc']);
  assert.equal(withoutCd.trainGroups[0].timetable.length, 3);

  const withoutBc = deleteSection(network, 'bc');
  assert.deepEqual(withoutBc.trainGroups[0].route.map((leg) => leg.sectionId), ['ab']);
  assert.equal(withoutBc.trainGroups[0].timetable.length, 2);
  assert.equal(withoutBc.trainGroups[0].timetable[1].dwell, 0);
});

test('timetable rows follow the route and recalculate departure changes', () => {
  const network = buildFixtureNetwork();
  const train = network.trainGroups[0];
  assert.equal(train.timetable.length, train.route.length + 1);
  assert.equal(train.timetable[0].arrival, '08:00');
  assert.equal(train.timetable[0].dwell, 0);
  assert.equal(train.timetable[1].dwell, 0);
  assert.equal(train.timetable[2].dwell, 0);

  for (let index = 1; index < train.timetable.length; index += 1) {
    const previous = train.timetable[index - 1];
    const row = train.timetable[index];
    assert.ok(parseTime(row.arrival) > parseTime(previous.arrival));
  }

  const moved = updateTrainDeparture(network, 't1', '09:15');
  assert.equal(moved.trainGroups[0].timetable[0].arrival, '09:15');
  assert.throws(() => updateTrainDeparture(network, 't1', '25:00'), RangeError);
  assert.equal(updateTrainDeparture(network, 'missing', '09:00'), network);
});

test('updateTimetableRow updates dwell/stops and cascades downstream arrivals', () => {
  const network = buildFixtureNetwork();
  const beforeLast = network.trainGroups[0].timetable[2].arrival;
  const next = updateTimetableRow(network, 't1', 1, { dwell: 5 });
  const row = next.trainGroups[0].timetable[1];
  assert.equal(row.dwell, 5);
  assert.equal(row.stops, true);
  const expectedLast = formatTime(parseTime(row.arrival) - parseTime(network.trainGroups[0].timetable[1].arrival) + parseTime(beforeLast) + 5);
  assert.equal(next.trainGroups[0].timetable[2].arrival, expectedLast);

  assert.equal(updateTimetableRow(network, 't1', 0, { dwell: 5 }), network);
  assert.equal(updateTimetableRow(network, 't1', 2, { dwell: 5 }), network);
  assert.equal(updateTimetableRow(network, 't1', 1, { reserveTime: -1 }), network);
  assert.equal(updateTimetableRow(network, 't1', 1, { stops: 'yes' }), network);
  assert.equal(updateTimetableRow(network, 't1', 9, { dwell: 1 }), network);
  assert.equal(updateTimetableRow(network, 'missing', 1, { dwell: 1 }), network);
});

test('updateTrainGroup validates patches and recalculates on dynamics changes', () => {
  const network = buildFixtureNetwork();
  assert.equal(updateTrainGroup(network, 't1', { intervalMinutes: 0 }), network);
  assert.equal(updateTrainGroup(network, 't1', { acceleration: 0.01 }), network);
  assert.equal(updateTrainGroup(network, 'missing', { serviceCount: 2 }), network);

  const updated = updateTrainGroup(network, 't1', { serviceCount: 5, intervalMinutes: 20 });
  assert.equal(updated.trainGroups[0].serviceCount, 5);
  assert.equal(updated.trainGroups[0].intervalMinutes, 20);
  assert.equal(updated.trainGroups[0].timetable.length, 3);
});

test('addTrainGroup validates input and expands services by interval', () => {
  const network = buildFixtureNetwork();
  assert.throws(() => addTrainGroup(network, {
    id: 't1',
    name: 'Duplicate',
    startTime: '09:00',
    serviceCount: 1,
    intervalMinutes: 30,
    route: fixtureRoute(),
  }), RangeError);
  assert.throws(() => addTrainGroup(network, {
    id: 't2',
    name: 'Bad interval',
    startTime: '09:00',
    serviceCount: 1,
    intervalMinutes: 0,
    route: fixtureRoute(),
  }), RangeError);
  assert.throws(() => addTrainGroup(network, {
    id: 't2',
    name: 'Bad route',
    startTime: '09:00',
    serviceCount: 1,
    intervalMinutes: 30,
    route: [{ sectionId: 'ab', fromStationId: 'a', toStationId: 'c' }],
  }), RangeError);

  const services = expandTrainGroups(network.trainGroups);
  assert.equal(services.length, 3);
  assert.equal(services[0].arrival, undefined);
  assert.equal(services[0].timetable[0].arrival, '08:00');
  assert.equal(services[1].timetable[0].arrival, '08:30');
  assert.equal(services[2].timetable[0].arrival, '09:00');
  assert.equal(services[2].serviceStartMinute, parseTime('09:00'));
});

test('reverseTrain reverses route legs and keeps timetable canonical', () => {
  const network = buildFixtureNetwork();
  const originalLastArrival = network.trainGroups[0].timetable[2].arrival;
  const reversed = reverseTrain(network, 't1');
  const train = reversed.trainGroups[0];
  assert.deepEqual(train.route, [
    { sectionId: 'bc', fromStationId: 'c', toStationId: 'b' },
    { sectionId: 'ab', fromStationId: 'b', toStationId: 'a' },
  ]);
  assert.equal(train.timetable.length, 3);
  assert.equal(train.timetable[0].arrival, originalLastArrival);
  assert.equal(reverseTrain(network, 'missing'), network);
});

test('setTrainRoute rejects invalid routes and trims route geometry as expected', () => {
  const network = buildFixtureNetwork();
  assert.equal(setTrainRoute(network, 't1', [{ sectionId: 'ab', fromStationId: 'a', toStationId: 'c' }]), network);
  assert.equal(setTrainRoute(network, 'missing', fixtureRoute()), network);

  const trimmed = setTrainRoute(network, 't1', [
    { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
  ]);
  assert.equal(trimmed.trainGroups[0].route.length, 1);
  assert.equal(trimmed.trainGroups[0].timetable.length, 2);
});

test('getRouteNextChoices advances a partial simple route toward the terminus', () => {
  const network = buildFixtureNetwork();
  assert.deepEqual(getRouteNextChoices(network, [], 'a', 'c'), [
    { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
  ]);
  assert.deepEqual(getRouteNextChoices(network, fixtureRoute().slice(0, 1), 'a', 'c'), [
    { sectionId: 'bc', fromStationId: 'b', toStationId: 'c' },
  ]);
  assert.deepEqual(getRouteNextChoices(network, fixtureRoute(), 'a', 'c'), []);
  assert.deepEqual(getRouteNextChoices(network, [], 'c', 'a'), [
    { sectionId: 'bc', fromStationId: 'c', toStationId: 'b' },
  ]);
  assert.deepEqual(getRouteNextChoices(network, [], 'a', 'a'), []);
  assert.deepEqual(getRouteNextChoices(network, [], 'a', 'missing'), []);
  assert.deepEqual(getRouteNextChoices(network, [], 'missing', 'c'), []);
});

test('getRouteNextChoices offers every branch that can reach the terminus and filters dead ends', () => {
  let network = buildFixtureNetwork();
  network = addStation(network, { id: 'd', name: 'Delta', tracks: 2, lines: ['1'] });
  network = addStation(network, { id: 'e', name: 'Echo', tracks: 2, lines: ['1'] });
  network = addSection(network, {
    id: 'ad',
    fromStationId: 'a',
    toStationId: 'd',
    distanceKm: 5,
    speedKmh: 100,
    tracks: 2,
  });
  network = addSection(network, {
    id: 'dc',
    fromStationId: 'd',
    toStationId: 'c',
    distanceKm: 5,
    speedKmh: 100,
    tracks: 2,
  });
  network = addSection(network, {
    id: 'be',
    fromStationId: 'b',
    toStationId: 'e',
    distanceKm: 5,
    speedKmh: 100,
    tracks: 2,
  });

  assert.deepEqual(
    getRouteNextChoices(network, [], 'a', 'c').map((leg) => leg.toStationId),
    ['b', 'd'],
  );
  assert.deepEqual(
    getRouteNextChoices(network, fixtureRoute().slice(0, 1), 'a', 'c').map((leg) => leg.toStationId),
    ['c'],
  );
  assert.deepEqual(
    getRouteNextChoices(network, [{ sectionId: 'ad', fromStationId: 'a', toStationId: 'd' }], 'a', 'c')
      .map((leg) => leg.toStationId),
    ['c'],
  );
});

test('deleteTrainGroup removes the group; missing group returns a copy', () => {
  const network = buildFixtureNetwork();
  const deleted = deleteTrainGroup(network, 't1');
  assert.equal(deleted.trainGroups.length, 0);
  const missing = deleteTrainGroup(network, 'missing');
  assert.notEqual(missing, network);
  assert.equal(missing.trainGroups.length, 1);
});

test('recalculateTrainTimetable respects startIndex and keeps canonical rows', () => {
  const network = buildFixtureNetwork();
  const train = network.trainGroups[0];
  const original = train.timetable;
  const edited = original.map((row, index) => (
    index === 1 ? { ...row, dwell: 4 } : row
  ));
  const rows = recalculateTrainTimetable(network, train, edited, 1);
  assert.equal(rows.length, original.length);
  assert.deepEqual(rows[0], original[0]);
  assert.equal(rows[1].dwell, 4);
  assert.notEqual(rows[2].arrival, original[2].arrival);
});

test('getPathGeometry resolves stations and rejects malformed routes', () => {
  const network = buildFixtureNetwork();
  const geometry = getPathGeometry(network, fixtureRoute());
  assert.deepEqual(geometry?.stations.map((station) => station.id), ['a', 'b', 'c']);
  assert.equal(getPathGeometry(network, []), null);
  assert.deepEqual(
    getPathGeometry(network, [{ sectionId: 'ab', fromStationId: 'b', toStationId: 'a' }])
      ?.stations.map((station) => station.id),
    ['b', 'a'],
  );
  assert.equal(getPathGeometry(network, [{ sectionId: 'ab', fromStationId: 'b', toStationId: 'c' }]), null);
  assert.equal(getPathGeometry(network, [
    { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
    { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
  ]), null);
});
