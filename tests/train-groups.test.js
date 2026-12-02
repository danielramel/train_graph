import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTrainGroup,
  expandTrainGroups,
  updateTrainGroup,
  updateTimetableRow,
} from '../public/src/domain.js';
import { validateProject } from '../public/src/schema.js';
import { parseTime } from '../public/src/utils.js';
import { renderApp } from '../public/src/view.js';

const stations = [
  { id: 'alpha', name: 'Alpha', distance: 0, speed: 60, tracks: 2, stoppable: true },
  { id: 'bravo', name: 'Bravo', distance: 10, speed: 60, tracks: 2, stoppable: true },
  { id: 'charlie', name: 'Charlie', distance: 20, speed: 0, tracks: 2, stoppable: true },
];

const emptyProject = { name: 'Test line', stations, trainGroups: [] };

const makeGroup = (project = emptyProject, overrides = {}) => addTrainGroup(project, {
  id: 'z72e',
  name: 'Z72E',
  startTime: '06:40',
  serviceCount: 3,
  intervalMinutes: 30,
  ...overrides,
});

test('expands one group into total services at the configured interval across midnight', () => {
  const project = makeGroup(emptyProject, { startTime: '23:40', serviceCount: 3 });
  const services = expandTrainGroups(project.trainGroups);

  assert.equal(services.length, 3);
  assert.deepEqual(services.map((service) => service.serviceStartMinute), [1420, 1450, 1480]);
  assert.deepEqual(
    services.map((service) => service.timetable[0].arrival),
    ['23:40', '00:10', '00:40'],
  );
});

test('a shared timetable edit applies to every expanded service', () => {
  const project = makeGroup();
  const updated = updateTimetableRow(project, 'z72e', 1, { run: 12 });
  const services = expandTrainGroups(updated.trainGroups);

  assert.deepEqual(services.map((service) => service.timetable[1].run), [12, 12, 12]);
  assert.deepEqual(
    services.map((service) => parseTime(service.timetable[1].arrival)),
    [412, 442, 472],
  );
});

test('changing group frequency changes the total generated service count', () => {
  const project = makeGroup();
  const updated = updateTrainGroup(project, 'z72e', {
    serviceCount: 20,
    intervalMinutes: 30,
  });
  const services = expandTrainGroups(updated.trainGroups);

  assert.equal(services.length, 20);
  assert.equal(services[19].serviceStartMinute, 970);
});

test('shows a group once in the timetable and each generated service on the graph', () => {
  const project = makeGroup(emptyProject, { startTime: '23:40' });
  const state = {
    page: 'workspace',
    loading: false,
    lineId: 'test',
    project,
    selectedTrainGroupId: 'z72e',
    saveStatus: 'Saved',
    saveError: false,
  };
  const timetableMarkup = renderApp({ ...state, view: 'timetable' });
  const graphMarkup = renderApp({ ...state, view: 'graph' });
  const serviceStartPositions = [...graphMarkup.matchAll(/<polyline points="([^"]+)"/g)]
    .map((match) => Number(match[1].split(',')[0]));

  assert.match(timetableMarkup, /23:40–00:40 · every 30 min · 3 services/);
  assert.equal(serviceStartPositions.length, 3);
  assert.ok(serviceStartPositions[1] > serviceStartPositions[0]);
});

test('validates group limits and normalizes old train records into single-service groups', () => {
  const project = makeGroup();
  const validated = validateProject({
    name: project.name,
    stations: project.stations,
    trains: project.trainGroups.map(({ serviceCount, intervalMinutes, ...train }) => train),
  });

  assert.equal(validated.trainGroups.length, 1);
  assert.equal(validated.trainGroups[0].serviceCount, 1);
  assert.throws(() => validateProject({
    ...project,
    trainGroups: [{ ...project.trainGroups[0], serviceCount: 101 }],
  }), /service count must be between/);
  assert.throws(() => validateProject({
    ...project,
    trainGroups: [{ ...project.trainGroups[0], intervalMinutes: 0 }],
  }), /interval must be between/);
});
