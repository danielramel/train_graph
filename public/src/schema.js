import { parseTime } from './utils.js';
import {
  DEFAULT_ACCELERATION,
  DEFAULT_DECELERATION,
  DEFAULT_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';
import { recalculateTrainTimetable } from './domain.js';
import {
  assert,
  isFiniteNumber,
  isNonEmptyString,
  isPlainObject,
  isValidAcceleration,
  isValidDeceleration,
  isValidIntervalMinutes,
  isValidSectionTracks,
  isValidServiceCount,
  isValidTracks,
} from './validation.js';

/** @typedef {import('./types.js').Project} Project */
/** @typedef {import('./types.js').Station} Station */
/** @typedef {import('./types.js').TimetableRow} TimetableRow */
/** @typedef {import('./types.js').TrainGroup} TrainGroup */

/**
 * Validate and normalize a persisted station. This is the boundary check for
 * data loaded from disk or from the API; domain mutation guards can assume
 * these invariants hold afterwards.
 * @param {unknown} station
 * @param {number} index
 * @param {number} totalCount
 * @returns {Station}
 */
const validateStation = (station, index, totalCount) => {
  assert(isPlainObject(station), `Station at index ${index} must be an object`);
  assert(isNonEmptyString(station.id), `Station at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(station.name), `Station "${station.id}" requires a non-empty name`);
  assert(isFiniteNumber(station.distance) && station.distance >= 0,
    `Station "${station.id}" requires a non-negative finite distance`);
  assert(isFiniteNumber(station.speed),
    `Station "${station.id}" requires a finite speed`);
  assert(isValidTracks(station.tracks),
    `Station "${station.id}" tracks must be an integer between 1 and 4`);
  assert(isValidSectionTracks(station.sectionTracks),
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
    sectionTracks: typeof station.sectionTracks === 'number' ? station.sectionTracks : 2,
  };
};

/**
 * @param {unknown} row
 * @param {number} index
 * @param {number} stationCount
 * @param {string} groupId
 * @returns {TimetableRow}
 */
const validateTimetableRow = (row, index, stationCount, groupId) => {
  assert(isPlainObject(row), `Timetable row ${index} on train group "${groupId}" must be an object`);
  assert(typeof row.arrival === 'string', `Timetable row ${index} on train group "${groupId}" requires an arrival time`);
  parseTime(row.arrival);
  assert('reserveTime' in row || 'extraRun' in row || 'run' in row,
    `Timetable row ${index} on train group "${groupId}" requires reserve time`);
  const rawReserveTime = 'reserveTime' in row
    ? row.reserveTime
    : 'extraRun' in row
      ? row.extraRun
      : 0;
  assert(typeof rawReserveTime === 'number' && Number.isInteger(rawReserveTime),
    `Timetable row ${index} on train group "${groupId}" reserve time must be an integer`);
  assert(typeof row.dwell === 'number' && Number.isInteger(row.dwell),
    `Timetable row ${index} on train group "${groupId}" dwell must be an integer`);
  assert(typeof row.stops === 'undefined' || typeof row.stops === 'boolean',
    `Timetable row ${index} on train group "${groupId}" stops must be a boolean`);
  assert(typeof row.sectionStops === 'undefined'
    || (typeof row.sectionStops === 'number' && Number.isInteger(row.sectionStops) && row.sectionStops >= 0),
  `Timetable row ${index} on train group "${groupId}" section stops must be a non-negative integer`);
  const isFirst = index === 0;
  const isLast = index === stationCount - 1;
  assert(isFirst ? rawReserveTime === 0 : rawReserveTime >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid reserve time`);
  assert(isFirst || isLast ? row.dwell === 0 : row.dwell >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid dwell time`);
  const stops = row.dwell > 0 ? true : (typeof row.stops === 'boolean' ? row.stops : true);
  const sectionStops = isFirst ? 0 : (typeof row.sectionStops === 'number' ? row.sectionStops : 0);
  const reserveTime = rawReserveTime;

  return {
    arrival: row.arrival,
    reserveTime,
    dwell: stops ? row.dwell : 0,
    stops,
    sectionStops,
  };
};

/**
 * Validate a persisted train group, migrate legacy fields, and normalize its
 * timetable using the shared domain calculation.
 * @param {unknown} group
 * @param {number} index
 * @param {Station[]} stations
 * @returns {TrainGroup}
 */
const validateTrainGroup = (group, index, stations) => {
  assert(isPlainObject(group), `Train group at index ${index} must be an object`);
  assert(isNonEmptyString(group.id), `Train group at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(group.name), `Train group "${group.id}" requires a non-empty name`);
  assert(group.direction === 1 || group.direction === -1,
    `Train group "${group.id}" direction must be 1 or -1`);
  assert(isValidServiceCount(group.serviceCount),
    `Train group "${group.id}" service count must be between 1 and ${MAX_GROUP_SERVICES}`);
  assert(isValidIntervalMinutes(group.intervalMinutes),
    `Train group "${group.id}" interval must be between 1 and ${MAX_GROUP_INTERVAL_MINUTES} minutes`);
  const acceleration = group.acceleration ?? DEFAULT_ACCELERATION;
  const deceleration = group.deceleration ?? DEFAULT_DECELERATION;
  assert(isValidAcceleration(acceleration),
    `Train group "${group.id}" acceleration must be at least 0.1 m/s²`);
  assert(isValidDeceleration(deceleration),
    `Train group "${group.id}" deceleration must be at least 0.1 m/s²`);

  const groupId = group.id.trim();
  const groupName = group.name.trim();
  const routeStations = group.direction === 1 ? stations : [...stations].reverse();
  const rawOriginStationId = group.originStationId;
  const rawTerminusStationId = group.terminusStationId;
  const hasOrigin = typeof rawOriginStationId === 'string';
  const hasTerminus = typeof rawTerminusStationId === 'string';
  assert(hasOrigin === hasTerminus,
    `Train group "${groupId}" must define both originStationId and terminusStationId`);
  const originStationId = typeof rawOriginStationId === 'string'
    ? rawOriginStationId.trim()
    : routeStations[0].id;
  const terminusStationId = typeof rawTerminusStationId === 'string'
    ? rawTerminusStationId.trim()
    : routeStations[routeStations.length - 1].id;
  const originIndex = routeStations.findIndex((station) => station.id === originStationId);
  const terminusIndex = routeStations.findIndex((station) => station.id === terminusStationId);
  assert(originIndex >= 0, `Train group "${group.id}" origin station does not exist`);
  assert(terminusIndex >= 0, `Train group "${group.id}" terminus station does not exist`);
  assert(terminusIndex > originIndex,
    `Train group "${group.id}" terminus must follow its origin in the selected direction`);

  const routeLength = terminusIndex - originIndex + 1;
  const rawTimetable = group.timetable;
  assert(Array.isArray(rawTimetable) && rawTimetable.length === routeLength,
    `Train group "${group.id}" timetable length must match its route (${routeLength})`);

  const validatedRows = rawTimetable.map((row, rowIndex) => (
    validateTimetableRow(row, rowIndex, routeLength, groupId)
  ));
  /** @type {TrainGroup} */
  const train = {
    id: groupId,
    name: groupName,
    direction: group.direction,
    originStationId,
    terminusStationId,
    serviceCount: group.serviceCount,
    intervalMinutes: group.intervalMinutes,
    acceleration,
    deceleration,
    timetable: validatedRows,
  };

  return {
    ...train,
    timetable: recalculateTrainTimetable(stations, train),
  };
};

/**
 * Validate a project loaded from disk or received from the API. Also migrates
 * legacy train fields and recomputes timetables with the current calculation
 * rules, so callers always receive a canonical project.
 * @param {unknown} value
 * @returns {Project}
 */
export const validateProject = (value) => {
  assert(isPlainObject(value), 'Project must be an object');
  assert(isNonEmptyString(value.name), 'Project requires a non-empty name');
  assert(Array.isArray(value.stations) && value.stations.length >= 2,
    'Project must contain at least 2 stations');
  const rawTrainGroups = Array.isArray(value.trainGroups)
    ? value.trainGroups
    : Array.isArray(value.trains)
      ? value.trains.map((train) => ({
        ...(isPlainObject(train) ? train : {}),
        serviceCount: 1,
        intervalMinutes: DEFAULT_GROUP_INTERVAL_MINUTES,
        acceleration: DEFAULT_ACCELERATION,
        deceleration: DEFAULT_DECELERATION,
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
