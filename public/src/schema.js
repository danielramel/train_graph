import { parseTime } from './utils.js';
import {
  DEFAULT_ACCELERATION,
  DEFAULT_DECELERATION,
  DEFAULT_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';
import {
  estimateRunningTime,
  getCalculationStations,
  recalculateTimetable,
} from './domain.js';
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

const validateTimetableRow = (row, index, stationCount, groupId) => {
  assert(isPlainObject(row), `Timetable row ${index} on train group "${groupId}" must be an object`);
  parseTime(row.arrival);
  assert('reserveTime' in row || 'extraRun' in row || 'run' in row,
    `Timetable row ${index} on train group "${groupId}" requires reserve time`);
  const reserveTime = 'reserveTime' in row
    ? row.reserveTime
    : 'extraRun' in row
      ? row.extraRun
      : 0;
  assert(Number.isInteger(reserveTime),
    `Timetable row ${index} on train group "${groupId}" reserve time must be an integer`);
  assert(Number.isInteger(row.dwell), `Timetable row ${index} on train group "${groupId}" dwell must be an integer`);
  assert(typeof row.stops === 'undefined' || typeof row.stops === 'boolean',
    `Timetable row ${index} on train group "${groupId}" stops must be a boolean`);
  assert(typeof row.sectionStops === 'undefined'
    || (Number.isInteger(row.sectionStops) && row.sectionStops >= 0),
  `Timetable row ${index} on train group "${groupId}" section stops must be a non-negative integer`);
  const isFirst = index === 0;
  const isLast = index === stationCount - 1;
  assert(isFirst ? reserveTime === 0 : reserveTime >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid reserve time`);
  assert(isFirst || isLast ? row.dwell === 0 : row.dwell >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid dwell time`);
  const stops = row.dwell > 0 ? true : (typeof row.stops === 'boolean' ? row.stops : true);
  const sectionStops = isFirst ? 0 : (row.sectionStops ?? 0);

  return {
    arrival: row.arrival,
    reserveTime,
    dwell: stops ? row.dwell : 0,
    stops,
    sectionStops,
  };
};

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

  const validatedRows = group.timetable.map((row, rowIndex) => (
    validateTimetableRow(row, rowIndex, routeLength, group.id)
  ));
  const calcStations = getCalculationStations(stations, group.direction);
  const baseRuns = validatedRows.map((_, rowIndex) => (
    rowIndex === 0
      ? 0
      : estimateRunningTime(calcStations, originIndex + rowIndex, acceleration, deceleration, {
        movingStart: validatedRows[rowIndex - 1].stops === false,
        movingEnd: validatedRows[rowIndex].stops === false,
        stops: validatedRows[rowIndex].sectionStops,
      })
  ));

  return {
    id: group.id.trim(),
    name: group.name.trim(),
    direction: group.direction,
    originStationId,
    terminusStationId,
    serviceCount: group.serviceCount,
    intervalMinutes: group.intervalMinutes,
    acceleration,
    deceleration,
    timetable: recalculateTimetable(validatedRows, 0, baseRuns),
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