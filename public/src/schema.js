import { parseTime } from './utils.js';
import {
  DEFAULT_ACCELERATION,
  DEFAULT_DECELERATION,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';
import { recalculateTrainTimetable } from './domain.js';
import {
  assert,
  getCommonLineNumbers,
  isFiniteNumber,
  isNonEmptyString,
  isPlainObject,
  isValidAcceleration,
  isValidDeceleration,
  isValidIntervalMinutes,
  isValidLineNumbers,
  isValidServiceCount,
  isValidTracks,
  normalizeLineNumbers,
} from './validation.js';

/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').PathLeg} PathLeg */
/** @typedef {import('./types.js').Section} Section */
/** @typedef {import('./types.js').Station} Station */
/** @typedef {import('./types.js').TimetableRow} TimetableRow */
/** @typedef {import('./types.js').TrainGroup} TrainGroup */

/**
 * @param {unknown} station
 * @param {number} index
 * @returns {Station}
 */
const validateStation = (station, index) => {
  assert(isPlainObject(station), `Station at index ${index} must be an object`);
  assert(isNonEmptyString(station.id), `Station at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(station.name), `Station "${station.id}" requires a non-empty name`);
  assert(isValidTracks(station.tracks),
    `Station "${station.id}" tracks must be an integer between 1 and 4`);
  const rawLines = station.lines ?? [];
  assert(isValidLineNumbers(rawLines),
    `Station "${station.id}" lines must be an array of non-empty strings`);

  return {
    id: station.id.trim(),
    name: station.name.trim(),
    tracks: station.tracks,
    lines: normalizeLineNumbers(rawLines),
  };
};

/**
 * @param {unknown} section
 * @param {number} index
 * @param {Map<string, Station>} stationsById
 * @returns {Section}
 */
const validateSection = (section, index, stationsById) => {
  assert(isPlainObject(section), `Section at index ${index} must be an object`);
  assert(isNonEmptyString(section.id), `Section at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(section.fromStationId),
    `Section "${section.id}" requires a non-empty fromStationId`);
  assert(isNonEmptyString(section.toStationId),
    `Section "${section.id}" requires a non-empty toStationId`);
  const id = section.id.trim();
  const fromStationId = section.fromStationId.trim();
  const toStationId = section.toStationId.trim();
  assert(fromStationId !== toStationId,
    `Section "${id}" must connect two different stations`);
  const fromStation = stationsById.get(fromStationId);
  const toStation = stationsById.get(toStationId);
  assert(fromStation, `Section "${id}" from station "${fromStationId}" does not exist`);
  assert(toStation, `Section "${id}" to station "${toStationId}" does not exist`);
  assert(isFiniteNumber(section.distanceKm) && section.distanceKm > 0,
    `Section "${id}" distanceKm must be a positive finite number`);
  assert(isFiniteNumber(section.speedKmh) && section.speedKmh > 0,
    `Section "${id}" speedKmh must be a positive finite number`);
  assert(isValidTracks(section.tracks),
    `Section "${id}" tracks must be an integer between 1 and 4`);

  return {
    id,
    fromStationId,
    toStationId,
    distanceKm: section.distanceKm,
    speedKmh: section.speedKmh,
    tracks: section.tracks,
    lines: getCommonLineNumbers(fromStation.lines, toStation.lines),
  };
};

/**
 * @param {unknown} value
 * @param {string} label
 * @param {Map<string, Section>} sectionsById
 * @param {Set<string>} stationIds
 * @returns {PathLeg[]}
 */
const validatePath = (value, label, sectionsById, stationIds) => {
  assert(Array.isArray(value) && value.length >= 1,
    `${label} must contain at least one section`);
  /** @type {PathLeg[]} */
  const path = [];
  /** @type {string[]} */
  const visitedStations = [];
  let previousTo = '';

  value.forEach((rawLeg, index) => {
    assert(isPlainObject(rawLeg), `${label} leg ${index} must be an object`);
    assert(isNonEmptyString(rawLeg.sectionId),
      `${label} leg ${index} requires a non-empty sectionId`);
    assert(isNonEmptyString(rawLeg.fromStationId),
      `${label} leg ${index} requires a non-empty fromStationId`);
    assert(isNonEmptyString(rawLeg.toStationId),
      `${label} leg ${index} requires a non-empty toStationId`);
    const sectionId = rawLeg.sectionId.trim();
    const fromStationId = rawLeg.fromStationId.trim();
    const toStationId = rawLeg.toStationId.trim();
    const section = sectionsById.get(sectionId);
    assert(section, `${label} leg ${index} references missing section "${sectionId}"`);
    const forward = section.fromStationId === fromStationId
      && section.toStationId === toStationId;
    const reverse = section.toStationId === fromStationId
      && section.fromStationId === toStationId;
    assert(forward || reverse,
      `${label} leg ${index} must match the endpoints of section "${sectionId}"`);
    if (index === 0) {
      assert(stationIds.has(fromStationId),
        `${label} leg 0 starts at missing station "${fromStationId}"`);
      visitedStations.push(fromStationId);
    } else {
      assert(previousTo === fromStationId,
        `${label} leg ${index} must start at "${previousTo}"`);
    }
    assert(stationIds.has(toStationId),
      `${label} leg ${index} ends at missing station "${toStationId}"`);
    visitedStations.push(toStationId);
    path.push({ sectionId, fromStationId, toStationId });
    previousTo = toStationId;
  });

  assert(new Set(visitedStations).size === visitedStations.length,
    `${label} must be a simple path without repeated stations`);
  return path;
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
  assert(typeof row.arrival === 'string',
    `Timetable row ${index} on train group "${groupId}" requires an arrival time`);
  parseTime(row.arrival);
  assert(typeof row.reserveTime === 'number' && Number.isInteger(row.reserveTime),
    `Timetable row ${index} on train group "${groupId}" reserve time must be an integer`);
  assert(typeof row.dwell === 'number' && Number.isInteger(row.dwell),
    `Timetable row ${index} on train group "${groupId}" dwell must be an integer`);
  assert(typeof row.stops === 'boolean',
    `Timetable row ${index} on train group "${groupId}" stops must be a boolean`);
  assert(typeof row.sectionStops === 'number' && Number.isInteger(row.sectionStops)
    && row.sectionStops >= 0,
  `Timetable row ${index} on train group "${groupId}" section stops must be a non-negative integer`);
  const isFirst = index === 0;
  const isLast = index === stationCount - 1;
  assert(isFirst ? row.reserveTime === 0 : row.reserveTime >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid reserve time`);
  assert(isFirst || isLast ? row.dwell === 0 : row.dwell >= 0,
    `Timetable row ${index} on train group "${groupId}" has invalid dwell time`);
  assert(!isFirst || row.sectionStops === 0,
    `Timetable row ${index} on train group "${groupId}" cannot have section stops at the origin`);
  const stops = row.dwell > 0 ? true : row.stops;
  const dwell = stops ? row.dwell : 0;

  return {
    arrival: row.arrival,
    reserveTime: row.reserveTime,
    dwell,
    stops,
    sectionStops: row.sectionStops,
  };
};

/**
 * Validate a persisted train group, its route and timetable, and normalize its
 * timetable using the shared domain calculation.
 * @param {unknown} group
 * @param {number} index
 * @param {Network} network
 * @param {Map<string, Section>} sectionsById
 * @param {Set<string>} stationIds
 * @returns {TrainGroup}
 */
const validateTrainGroup = (group, index, network, sectionsById, stationIds) => {
  assert(isPlainObject(group), `Train group at index ${index} must be an object`);
  assert(isNonEmptyString(group.id), `Train group at index ${index} requires a non-empty id`);
  assert(isNonEmptyString(group.name), `Train group "${group.id}" requires a non-empty name`);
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

  const id = group.id.trim();
  const name = group.name.trim();
  const route = validatePath(group.route, `Train group "${id}" route`, sectionsById, stationIds);
  const routeLength = route.length + 1;
  const rawTimetable = group.timetable;
  assert(Array.isArray(rawTimetable) && rawTimetable.length === routeLength,
    `Train group "${id}" timetable length must match its route (${routeLength})`);

  const validatedRows = rawTimetable.map((row, rowIndex) => (
    validateTimetableRow(row, rowIndex, routeLength, id)
  ));
  /** @type {TrainGroup} */
  const train = {
    id,
    name,
    route,
    serviceCount: group.serviceCount,
    intervalMinutes: group.intervalMinutes,
    acceleration,
    deceleration,
    timetable: validatedRows,
  };

  return {
    ...train,
    timetable: recalculateTrainTimetable(network, train),
  };
};

/**
 * Validate and normalize a persisted network. This is the boundary check for
 * data loaded from disk or received from the API.
 * @param {unknown} value
 * @returns {Network}
 */
export const validateNetwork = (value) => {
  assert(isPlainObject(value), 'Network must be an object');
  assert(isNonEmptyString(value.name), 'Network requires a non-empty name');
  assert(Array.isArray(value.stations) && value.stations.length >= 1,
    'Network must contain at least 1 station');
  assert(Array.isArray(value.sections), 'Network sections must be an array');
  assert(Array.isArray(value.trainGroups), 'Network trainGroups must be an array');

  const stations = value.stations.map((station, index) => validateStation(station, index));
  const stationIds = new Set(stations.map((station) => station.id));
  assert(stationIds.size === stations.length, 'Station IDs must be unique');
  const stationsById = new Map(stations.map((station) => [station.id, station]));

  const sections = value.sections.map((section, index) => (
    validateSection(section, index, stationsById)
  ));
  const sectionsById = new Map(sections.map((section) => [section.id, section]));
  assert(sectionsById.size === sections.length, 'Section IDs must be unique');

  const networkName = value.name.trim();
  const baseNetwork = {
    name: networkName,
    stations,
    sections,
    trainGroups: [],
  };

  const trainGroups = value.trainGroups.map((group, index) => (
    validateTrainGroup(group, index, baseNetwork, sectionsById, stationIds)
  ));
  const groupIds = new Set(trainGroups.map((group) => group.id));
  assert(groupIds.size === trainGroups.length, 'Train group IDs must be unique');

  return {
    name: networkName,
    stations,
    sections,
    trainGroups,
  };
};
