import { parseTime } from './utils.js';
import {
  DEFAULT_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

const validateStation = (station, index, totalCount) => {
  assert(isPlainObject(station), `Station at index ${index} must be an object`);
  assert(isNonEmptyString(station.id), `Station at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(station.name), `Station "${station.id}" requires a non-empty name`);
  assert(typeof station.distance === 'number' && Number.isFinite(station.distance) && station.distance >= 0,
    `Station "${station.id}" requires a non-negative finite distance`);
  assert(typeof station.speed === 'number' && Number.isFinite(station.speed),
    `Station "${station.id}" requires a finite speed`);
  assert(Number.isInteger(station.tracks) && station.tracks >= 1 && station.tracks <= 4,
    `Station "${station.id}" tracks must be an integer between 1 and 4`);
  assert(
    typeof station.stoppable === 'undefined' || typeof station.stoppable === 'boolean',
    `Station "${station.id}" stoppable must be a boolean`,
  );
  assert(
    typeof station.sectionTracks === 'undefined'
      || (Number.isInteger(station.sectionTracks) && station.sectionTracks >= 1 && station.sectionTracks <= 4),
    `Station "${station.id}" section tracks must be an integer between 1 and 4`,
  );

  if (index === 0) {
    assert(station.distance === 0, 'First station distance must be 0');
  }
  if (index === totalCount - 1) {
    assert(station.speed === 0, 'Final station speed must be 0');
  } else {
    assert(station.speed > 0, `Station "${station.id}" section speed must be greater than 0`);
  }

  return {
    id: station.id.trim(),
    name: station.name.trim(),
    distance: station.distance,
    speed: station.speed,
    tracks: station.tracks,
    stoppable: typeof station.stoppable === 'boolean' ? station.stoppable : true,
    sectionTracks: typeof station.sectionTracks === 'number' ? station.sectionTracks : 2,
  };
};

const validateTimetableRow = (row, index, stationCount, groupId) => {
  assert(isPlainObject(row), `Timetable row ${index} on train group "${groupId}" must be an object`);
  parseTime(row.arrival);
  assert(Number.isInteger(row.run), `Timetable row ${index} on train group "${groupId}" run must be an integer`);
  assert(Number.isInteger(row.dwell), `Timetable row ${index} on train group "${groupId}" dwell must be an integer`);
  assert(typeof row.stop === 'boolean', `Timetable row ${index} on train group "${groupId}" stop must be a boolean`);

  const isFirst = index === 0;
  const isLast = index === stationCount - 1;
  assert(isFirst ? row.run === 0 : row.run >= 1,
    `Timetable row ${index} on train group "${groupId}" has invalid running time`);
  assert(isFirst || isLast ? row.dwell === 0 : row.dwell >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid dwell time`);

  return {
    arrival: row.arrival,
    run: row.run,
    dwell: row.dwell,
    stop: row.stop,
  };
};

const validateTrainGroup = (group, index, stations) => {
  assert(isPlainObject(group), `Train group at index ${index} must be an object`);
  assert(isNonEmptyString(group.id), `Train group at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(group.name), `Train group "${group.id}" requires a non-empty name`);
  assert(group.direction === 1 || group.direction === -1,
    `Train group "${group.id}" direction must be 1 or -1`);
  assert(Number.isInteger(group.serviceCount) && group.serviceCount >= 1
    && group.serviceCount <= MAX_GROUP_SERVICES,
  `Train group "${group.id}" service count must be between 1 and ${MAX_GROUP_SERVICES}`);
  assert(Number.isInteger(group.intervalMinutes) && group.intervalMinutes >= 1
    && group.intervalMinutes <= MAX_GROUP_INTERVAL_MINUTES,
  `Train group "${group.id}" interval must be between 1 and ${MAX_GROUP_INTERVAL_MINUTES} minutes`);

  const routeStations = group.direction === 1 ? stations : [...stations].reverse();
  const hasOrigin = typeof group.originStationId === 'string';
  const hasTerminus = typeof group.terminusStationId === 'string';
  assert(hasOrigin === hasTerminus,
    `Train group "${group.id}" must define both originStationId and terminusStationId`);
  const originStationId = hasOrigin ? group.originStationId.trim() : routeStations[0].id;
  const terminusStationId = hasTerminus
    ? group.terminusStationId.trim()
    : routeStations[routeStations.length - 1].id;
  const originIndex = routeStations.findIndex((station) => station.id === originStationId);
  const terminusIndex = routeStations.findIndex((station) => station.id === terminusStationId);
  assert(originIndex >= 0, `Train group "${group.id}" origin station does not exist`);
  assert(terminusIndex >= 0, `Train group "${group.id}" terminus station does not exist`);
  assert(terminusIndex > originIndex,
    `Train group "${group.id}" terminus must follow its origin in the selected direction`);

  const routeLength = terminusIndex - originIndex + 1;
  assert(Array.isArray(group.timetable) && group.timetable.length === routeLength,
    `Train group "${group.id}" timetable length must match its route (${routeLength})`);

  return {
    id: group.id.trim(),
    name: group.name.trim(),
    direction: group.direction,
    originStationId,
    terminusStationId,
    serviceCount: group.serviceCount,
    intervalMinutes: group.intervalMinutes,
    timetable: group.timetable.map((row, rowIndex) => (
      validateTimetableRow(row, rowIndex, routeLength, group.id)
    )),
  };
};

export const validateProject = (value) => {
  assert(isPlainObject(value), 'Project must be an object');
  assert(isNonEmptyString(value.name), 'Project requires a non-empty name');
  assert(Array.isArray(value.stations) && value.stations.length >= 2,
    'Project must contain at least 2 stations');
  const rawTrainGroups = Array.isArray(value.trainGroups)
    ? value.trainGroups
    : Array.isArray(value.trains)
      ? value.trains.map((train) => ({
        ...train,
        serviceCount: 1,
        intervalMinutes: DEFAULT_GROUP_INTERVAL_MINUTES,
      }))
      : null;
  assert(rawTrainGroups, 'Project trainGroups must be an array');

  const stations = value.stations.map((station, index, list) => (
    validateStation(station, index, list.length)
  ));

  const stationIds = new Set(stations.map((station) => station.id));
  assert(stationIds.size === stations.length, 'Station IDs must be unique');

  const distancesOrdered = stations.every((station, index) => (
    index === 0 || station.distance >= stations[index - 1].distance
  ));
  assert(distancesOrdered, 'Stations must be ordered by non-decreasing distance');

  const trainGroups = rawTrainGroups.map((group, index) => (
    validateTrainGroup(group, index, stations)
  ));

  const groupIds = new Set(trainGroups.map((group) => group.id));
  assert(groupIds.size === trainGroups.length, 'Train group IDs must be unique');

  return {
    name: value.name.trim(),
    stations,
    trainGroups,
  };
};