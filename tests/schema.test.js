import assert from 'node:assert/strict';
import test from 'node:test';
import { recalculateTrainTimetable } from '../public/src/domain.js';
import { validateNetwork } from '../public/src/schema.js';
import { buildFixtureNetwork } from './helpers.js';

test('validateNetwork normalizes station data, section lines, and canonical timetable', () => {
  const base = buildFixtureNetwork();
  const raw = {
    ...base,
    name: '  Trimmed Network  ',
    stations: base.stations.map((station) => (
      station.id === 'a'
        ? { ...station, name: '  Alpha  ', lines: [' 1 ', '1', '2'] }
        : station
    )),
    sections: base.sections.map((section) => (
      section.id === 'ab' ? { ...section, lines: ['9', '9'] } : section
    )),
    trainGroups: base.trainGroups.map((group) => ({
      ...group,
      name: '  RE1  ',
      timetable: group.timetable.map((row, index) => (
        index === 1 ? { ...row, arrival: '23:59', dwell: 5 } : { ...row, arrival: '00:01' }
      )),
    })),
  };

  const validated = validateNetwork(raw);
  assert.equal(validated.name, 'Trimmed Network');
  const stationA = validated.stations.find((station) => station.id === 'a');
  assert.equal(stationA?.name, 'Alpha');
  assert.deepEqual(stationA?.lines, ['1', '2']);
  assert.deepEqual(validated.sections.find((section) => section.id === 'ab')?.lines, ['1']);
  assert.equal(validated.trainGroups[0].name, 'RE1');

  const train = validated.trainGroups[0];
  assert.equal(train.timetable.length, 3);
  assert.equal(train.timetable[1].dwell, 5);
  assert.equal(train.timetable[1].stops, true);
  assert.equal(train.timetable[1].arrival, recalculateTrainTimetable(validated, train)[1].arrival);
  assert.deepEqual(
    recalculateTrainTimetable(validated, train),
    train.timetable,
  );
});

test('validateNetwork rejects invalid structures and values', () => {
  const base = buildFixtureNetwork();
  assert.throws(() => validateNetwork(null), /Network must be an object/);
  assert.throws(() => validateNetwork({ ...base, name: '  ' }), /non-empty name/);
  assert.throws(() => validateNetwork({ ...base, stations: 'none' }), /stations must be an array/);
  assert.deepEqual(
    validateNetwork({ name: 'Empty', stations: [], sections: [], trainGroups: [] }),
    { name: 'Empty', stations: [], sections: [], trainGroups: [] },
  );
  assert.throws(() => validateNetwork({
    ...base,
    stations: base.stations.map((station) => (
      station.id === 'a' ? { ...station, tracks: 5 } : station
    )),
  }), /tracks must be an integer between 1 and 4/);
  assert.throws(() => validateNetwork({
    ...base,
    stations: [...base.stations, { ...base.stations[0] }],
  }), /Station IDs must be unique/);
  assert.throws(() => validateNetwork({
    ...base,
    sections: base.sections.map((section) => (
      section.id === 'ab' ? { ...section, toStationId: 'missing' } : section
    )),
  }), /does not exist/);
  assert.throws(() => validateNetwork({
    ...base,
    sections: base.sections.map((section) => (
      section.id === 'ab' ? { ...section, distanceKm: -1 } : section
    )),
  }), /distanceKm must be a positive finite number/);
});

test('validateNetwork rejects malformed routes and timetables', () => {
  const base = buildFixtureNetwork();
  assert.throws(() => validateNetwork({
    ...base,
    trainGroups: base.trainGroups.map((group) => ({
      ...group,
      route: [
        ...group.route,
        { sectionId: 'bc', fromStationId: 'c', toStationId: 'b' },
        { sectionId: 'ab', fromStationId: 'b', toStationId: 'a' },
      ],
      timetable: [
        ...group.timetable,
        group.timetable[group.timetable.length - 1],
        group.timetable[group.timetable.length - 1],
      ],
    })),
  }), /simple path/);
  assert.throws(() => validateNetwork({
    ...base,
    trainGroups: base.trainGroups.map((group) => ({
      ...group,
      route: [{ sectionId: 'ab', fromStationId: 'a', toStationId: 'c' }, group.route[1]],
    })),
  }), /match the endpoints/);
  assert.throws(() => validateNetwork({
    ...base,
    trainGroups: base.trainGroups.map((group) => ({
      ...group,
      timetable: group.timetable.slice(0, 2),
    })),
  }), /timetable length must match its route/);
  assert.throws(() => validateNetwork({
    ...base,
    trainGroups: base.trainGroups.map((group) => ({
      ...group,
      timetable: group.timetable.map((row, index) => (
        index === 0 ? { ...row, dwell: 2 } : row
      )),
    })),
  }), /invalid dwell time/);
  assert.throws(() => validateNetwork({
    ...base,
    trainGroups: base.trainGroups.map((group) => ({
      ...group,
      timetable: group.timetable.map((row, index) => (
        index === 0 ? { ...row, arrival: '9am' } : row
      )),
    })),
  }), /HH:MM/);
});
