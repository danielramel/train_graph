import { formatTime, parseTime } from './utils.js';
import {
  DEFAULT_ACCELERATION,
  DEFAULT_DECELERATION,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';
import { calculateSectionRunningTime } from './runningTime.js';
import {
  getCommonLineNumbers,
  isFiniteNumber,
  isNonEmptyString,
  isValidAcceleration,
  isValidDeceleration,
  isValidGroupName,
  isValidIntervalMinutes,
  isValidLineNumbers,
  isValidServiceCount,
  isValidTracks,
  normalizeLineNumbers,
} from './validation.js';

/** @typedef {import('./types.js').ExpandedTrainService} ExpandedTrainService */
/** @typedef {import('./types.js').InfrastructureStats} InfrastructureStats */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').PathLeg} PathLeg */
/** @typedef {import('./types.js').RouteContinuation} RouteContinuation */
/** @typedef {import('./types.js').RouteContinuations} RouteContinuations */
/** @typedef {import('./types.js').RouteGeometry} RouteGeometry */
/** @typedef {import('./types.js').RouteServiceSegment} RouteServiceSegment */
/** @typedef {import('./types.js').RunningTimeDetails} RunningTimeDetails */
/** @typedef {import('./types.js').RunningTimeOptions} RunningTimeOptions */
/** @typedef {import('./types.js').Section} Section */
/** @typedef {import('./types.js').SectionPatch} SectionPatch */
/** @typedef {import('./types.js').Station} Station */
/** @typedef {import('./types.js').StationPatch} StationPatch */
/** @typedef {import('./types.js').TimetableProjectionRow} TimetableProjectionRow */
/** @typedef {import('./types.js').TimetableRow} TimetableRow */
/** @typedef {import('./types.js').TimetableRowPatch} TimetableRowPatch */
/** @typedef {import('./types.js').TimetableSummary} TimetableSummary */
/** @typedef {import('./types.js').TrainGroup} TrainGroup */
/** @typedef {import('./types.js').TrainGroupPatch} TrainGroupPatch */

/**
 * Resolve an ordered path into its station and section objects. Returns null
 * when a leg is malformed, a section is missing, endpoints do not match, or
 * consecutive legs do not connect.
 * @param {Network} network
 * @param {PathLeg[]} path
 * @returns {{ stations: Station[], sections: Section[] } | null}
 */
export const getPathGeometry = (network, path) => {
  if (!Array.isArray(path) || path.length === 0) return null;
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  const sectionById = new Map(network.sections.map((section) => [section.id, section]));
  /** @type {Station[]} */
  const stations = [];
  /** @type {Section[]} */
  const sections = [];

  for (let index = 0; index < path.length; index += 1) {
    const leg = path[index];
    if (!leg || typeof leg.sectionId !== 'string' || typeof leg.fromStationId !== 'string'
      || typeof leg.toStationId !== 'string') return null;
    const section = sectionById.get(leg.sectionId);
    if (!section) return null;
    const forward = section.fromStationId === leg.fromStationId
      && section.toStationId === leg.toStationId;
    const reverse = section.toStationId === leg.fromStationId
      && section.fromStationId === leg.toStationId;
    if (!forward && !reverse) return null;

    if (index === 0) {
      const from = stationById.get(leg.fromStationId);
      if (!from) return null;
      stations.push(from);
    } else if (stations[stations.length - 1].id !== leg.fromStationId) {
      return null;
    }
    const to = stationById.get(leg.toStationId);
    if (!to) return null;
    stations.push(to);
    sections.push(section);
  }
  return { stations, sections };
};

/** @param {PathLeg[]} path @returns {PathLeg[]} */
const normalizePath = (path) => path.map((leg) => ({
  sectionId: leg.sectionId,
  fromStationId: leg.fromStationId,
  toStationId: leg.toStationId,
}));

/** @param {PathLeg} leg @returns {PathLeg} */
const reverseLeg = (leg) => ({
  sectionId: leg.sectionId,
  fromStationId: leg.toStationId,
  toStationId: leg.fromStationId,
});

/**
 * Reverse a path while keeping each leg directed from its new origin to its
 * new destination.
 * @param {PathLeg[]} path
 * @returns {PathLeg[]}
 */
export const reversePath = (path) => [...path].reverse().map(reverseLeg);

/**
 * @param {Network} network
 * @param {PathLeg[]} path
 * @returns {{ stations: Station[], sections: Section[] } | null}
 */
const getSimplePathGeometry = (network, path) => {
  const geometry = getPathGeometry(network, path);
  if (!geometry) return null;
  const stationIds = new Set(geometry.stations.map((station) => station.id));
  if (stationIds.size !== geometry.stations.length) return null;
  return geometry;
};

/**
 * Trim a path to the subpath between two stations on it.
 * @param {Network} network
 * @param {PathLeg[]} route
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @returns {PathLeg[] | null}
 */
export const trimRoute = (network, route, originStationId, terminusStationId) => {
  const geometry = getPathGeometry(network, route);
  if (!geometry) return null;
  const originIndex = geometry.stations.findIndex((station) => station.id === originStationId);
  const terminusIndex = geometry.stations.findIndex((station) => station.id === terminusStationId);
  if (originIndex < 0 || terminusIndex <= originIndex) return null;
  return normalizePath(route.slice(originIndex, terminusIndex));
};

/**
 * @param {Network} network
 * @param {PathLeg[]} route
 * @returns {RouteGeometry | null}
 */
export const getRouteGeometry = (network, route) => {
  const geometry = getPathGeometry(network, route);
  if (!geometry) return null;
  /** @type {number[]} */
  const stationDistances = [0];
  let totalDistance = 0;
  for (const section of geometry.sections) {
    totalDistance += section.distanceKm;
    stationDistances.push(totalDistance);
  }
  return {
    ...geometry,
    stationDistances,
    totalDistance,
    sectionCount: geometry.sections.length,
    maxSpeed: geometry.sections.length > 0
      ? Math.max(...geometry.sections.map((section) => section.speedKmh))
      : 0,
  };
};

/**
 * Find the shortest section path between two stations. Returns null when the
 * stations are disconnected or invalid.
 * @param {Network} network
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @returns {PathLeg[] | null}
 */
export const findRouteBetweenStations = (network, originStationId, terminusStationId) => {
  if (!isNonEmptyString(originStationId) || !isNonEmptyString(terminusStationId)) return null;
  if (originStationId === terminusStationId) return null;
  const stationIds = new Set(network.stations.map((station) => station.id));
  if (!stationIds.has(originStationId) || !stationIds.has(terminusStationId)) return null;

  /** @type {Map<string, { toStationId: string, sectionId: string, distanceKm: number }[]>} */
  const adjacency = new Map();
  const addEdge = (
    /** @type {string} */ fromStationId,
    /** @type {string} */ toStationId,
    /** @type {Section} */ section,
  ) => {
    const edges = adjacency.get(fromStationId) ?? [];
    edges.push({ toStationId, sectionId: section.id, distanceKm: section.distanceKm });
    adjacency.set(fromStationId, edges);
  };
  for (const section of network.sections) {
    addEdge(section.fromStationId, section.toStationId, section);
    addEdge(section.toStationId, section.fromStationId, section);
  }

  /** @type {Map<string, number>} */
  const distances = new Map([[originStationId, 0]]);
  /** @type {Map<string, { fromStationId: string, sectionId: string }>} */
  const previous = new Map();
  /** @type {Set<string>} */
  const settled = new Set();

  while (settled.size < stationIds.size) {
    let currentId = '';
    let currentDistance = Infinity;
    for (const [stationId, distance] of distances) {
      if (!settled.has(stationId) && distance < currentDistance) {
        currentId = stationId;
        currentDistance = distance;
      }
    }
    if (!currentId) break;
    if (currentId === terminusStationId) break;
    settled.add(currentId);

    for (const edge of adjacency.get(currentId) ?? []) {
      if (settled.has(edge.toStationId)) continue;
      const nextDistance = currentDistance + edge.distanceKm;
      if (nextDistance < (distances.get(edge.toStationId) ?? Infinity)) {
        distances.set(edge.toStationId, nextDistance);
        previous.set(edge.toStationId, {
          fromStationId: currentId,
          sectionId: edge.sectionId,
        });
      }
    }
  }

  if (!previous.has(terminusStationId)) return null;
  /** @type {PathLeg[]} */
  const legs = [];
  let cursor = terminusStationId;
  while (cursor !== originStationId) {
    const step = previous.get(cursor);
    if (!step) return null;
    legs.push({
      sectionId: step.sectionId,
      fromStationId: step.fromStationId,
      toStationId: cursor,
    });
    cursor = step.fromStationId;
  }
  return legs.reverse();
};

/**
 * Find simple ways to extend a route at either endpoint using connected
 * sections. Candidates that would repeat a station are omitted.
 * @param {Network} network
 * @param {PathLeg[]} route
 * @returns {RouteContinuations}
 */
export const getRouteContinuations = (network, route) => {
  const geometry = getSimplePathGeometry(network, route);
  /** @type {RouteContinuations} */
  const continuations = { before: [], after: [] };
  if (!geometry) return continuations;

  const origin = geometry.stations[0];
  const terminus = geometry.stations[geometry.stations.length - 1];
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  const usedStationIds = new Set(geometry.stations.map((station) => station.id));

  /**
   * @param {Section} section
   * @param {string} stationId
   * @returns {string | null}
   */
  const otherStationId = (section, stationId) => {
    if (section.fromStationId === stationId) return section.toStationId;
    if (section.toStationId === stationId) return section.fromStationId;
    return null;
  };

  /** @type {Set<string>} */
  const seenBefore = new Set();
  for (const section of network.sections) {
    const neighborId = otherStationId(section, origin.id);
    if (!neighborId || usedStationIds.has(neighborId) || !stationById.has(neighborId)) continue;
    if (seenBefore.has(section.id)) continue;
    seenBefore.add(section.id);
    continuations.before.push({
      legs: [{
        sectionId: section.id,
        fromStationId: neighborId,
        toStationId: origin.id,
      }],
      startStationId: neighborId,
      endStationId: origin.id,
    });
  }

  /** @type {Set<string>} */
  const seenAfter = new Set();
  for (const section of network.sections) {
    const neighborId = otherStationId(section, terminus.id);
    if (!neighborId || usedStationIds.has(neighborId) || !stationById.has(neighborId)) continue;
    if (seenAfter.has(section.id)) continue;
    seenAfter.add(section.id);
    continuations.after.push({
      legs: [{
        sectionId: section.id,
        fromStationId: terminus.id,
        toStationId: neighborId,
      }],
      startStationId: terminus.id,
      endStationId: neighborId,
    });
  }

  return continuations;
};

/**
 * Direct section choices that can extend a partial route toward a fixed
 * terminus without revisiting a station. Only neighbouring stations from which
 * the terminus is still reachable are returned, so every offered choice can
 * eventually produce a valid simple route.
 * @param {Network} network
 * @param {PathLeg[]} route Empty, or a simple path starting at the origin.
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @returns {PathLeg[]}
 */
export const getRouteNextChoices = (network, route, originStationId, terminusStationId) => {
  if (!isNonEmptyString(originStationId) || !isNonEmptyString(terminusStationId)) return [];
  if (originStationId === terminusStationId || !Array.isArray(route)) return [];
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  if (!stationById.has(originStationId) || !stationById.has(terminusStationId)) return [];

  /** @type {Set<string>} */
  const usedStationIds = new Set([originStationId]);
  let currentStationId = originStationId;
  if (route.length > 0) {
    const geometry = getSimplePathGeometry(network, route);
    if (!geometry || geometry.stations[0].id !== originStationId) return [];
    for (const station of geometry.stations) usedStationIds.add(station.id);
    currentStationId = geometry.stations[geometry.stations.length - 1].id;
  }
  if (currentStationId === terminusStationId || usedStationIds.has(terminusStationId)) return [];

  /** @type {Map<string, string[]>} */
  const adjacency = new Map();
  /** @param {string} fromId @param {string} toId */
  const addNeighbor = (fromId, toId) => {
    const neighbors = adjacency.get(fromId) ?? [];
    if (!neighbors.includes(toId)) neighbors.push(toId);
    adjacency.set(fromId, neighbors);
  };
  for (const section of network.sections) {
    if (!stationById.has(section.fromStationId) || !stationById.has(section.toStationId)) continue;
    addNeighbor(section.fromStationId, section.toStationId);
    addNeighbor(section.toStationId, section.fromStationId);
  }

  /** @param {string} startStationId @returns {boolean} */
  const canStillReachTerminus = (startStationId) => {
    if (startStationId === terminusStationId) return true;
    const queue = [startStationId];
    const seen = new Set([startStationId]);
    while (queue.length > 0) {
      const stationId = queue.shift();
      if (!stationId) continue;
      for (const neighborId of adjacency.get(stationId) ?? []) {
        if (neighborId === terminusStationId) return true;
        if (usedStationIds.has(neighborId) || seen.has(neighborId)) continue;
        seen.add(neighborId);
        queue.push(neighborId);
      }
    }
    return false;
  };

  /** @type {PathLeg[]} */
  const choices = [];
  for (const neighborId of adjacency.get(currentStationId) ?? []) {
    if (usedStationIds.has(neighborId) || !canStillReachTerminus(neighborId)) continue;
    const section = network.sections.find((item) => (
      (item.fromStationId === currentStationId && item.toStationId === neighborId)
      || (item.toStationId === currentStationId && item.fromStationId === neighborId)
    ));
    if (!section) continue;
    choices.push({
      sectionId: section.id,
      fromStationId: currentStationId,
      toStationId: neighborId,
    });
  }
  return choices;
};

/**
 * @param {Network} network
 * @param {TrainGroup} train
 * @returns {Station[]}
 */
export const getTrainRouteStations = (network, train) => {
  const geometry = getPathGeometry(network, train.route);
  if (!geometry) throw new RangeError(`Invalid route for train "${train.id}"`);
  return geometry.stations;
};

/**
 * Train groups whose route shares at least one section with the given route.
 * @param {Network} network
 * @param {PathLeg[]} route
 * @returns {TrainGroup[]}
 */
export const getRouteTrainGroups = (network, route) => {
  const sectionIds = new Set(route.map((leg) => leg.sectionId));
  return network.trainGroups.filter((group) => (
    group.route.some((leg) => sectionIds.has(leg.sectionId))
  ));
};

/**
 * @param {Section} section
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {RunningTimeOptions} [options]
 * @returns {RunningTimeDetails}
 */
const estimateSectionRunningTimeDetails = (
  section,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  options = {},
) => calculateSectionRunningTime(
  section.distanceKm,
  section.speedKmh,
  acceleration,
  deceleration,
  options.movingStart === true,
  options.movingEnd === true,
  Math.max(0, Math.round(options.stops ?? 0)),
);

/**
 * @param {TimetableRow[]} rows
 * @returns {boolean[]}
 */
const getStopFlags = (rows) => rows.map((row, index) => {
  if (index === 0 || index === rows.length - 1) return true;
  const dwell = Math.max(0, Math.round(row.dwell ?? 0));
  return dwell > 0 ? true : row.stops !== false;
});

/**
 * Allocate whole-minute running times across rows. Consecutive pass-through
 * rows share one rounding boundary between actual stops, so leftover seconds
 * carry forward until the next stop.
 * @param {RunningTimeDetails[]} details
 * @param {boolean[]} stopFlags
 * @returns {number[]}
 */
const allocateBaseRuns = (details, stopFlags) => {
  const runs = details.map(() => 0);
  let chainSeconds = 0;
  let roundedMinutes = 0;
  for (let index = 1; index < details.length; index += 1) {
    chainSeconds += details[index].seconds;
    const isChainEnd = index === details.length - 1 || stopFlags[index] !== false;
    if (!isChainEnd) {
      const elapsedMinutes = Math.ceil(chainSeconds / 60);
      runs[index] = elapsedMinutes - roundedMinutes;
      roundedMinutes = elapsedMinutes;
      continue;
    }
    const elapsedMinutes = Math.max(1, Math.ceil(chainSeconds / 60));
    runs[index] = elapsedMinutes - roundedMinutes;
    chainSeconds = 0;
    roundedMinutes = 0;
  }
  return runs;
};

/** @param {TrainGroup | null | undefined} train @returns {{ acceleration: number, deceleration: number }} */
const getTrainDynamics = (train) => ({
  acceleration: train?.acceleration ?? DEFAULT_ACCELERATION,
  deceleration: train?.deceleration ?? DEFAULT_DECELERATION,
});

/**
 * @param {Section[]} routeSections
 * @param {TimetableRow[]} rows
 * @param {number} acceleration
 * @param {number} deceleration
 * @returns {RunningTimeDetails[]}
 */
const getRouteBaseRunDetails = (routeSections, rows, acceleration, deceleration) => {
  if (routeSections.length !== rows.length - 1) {
    throw new RangeError('Train route length does not match timetable rows');
  }
  const stopFlags = getStopFlags(rows);
  return rows.map((row, index) => {
    if (index === 0) return { minutes: 0, seconds: 0 };
    const section = routeSections[index - 1];
    return estimateSectionRunningTimeDetails(section, acceleration, deceleration, {
      movingStart: stopFlags[index - 1] === false,
      movingEnd: stopFlags[index] === false,
      stops: row.sectionStops ?? 0,
    });
  });
};

/**
 * @param {TimetableRow[]} timetable
 * @param {number} [startIndex]
 * @param {number[]} [baseRuns]
 * @returns {TimetableRow[]}
 */
export const recalculateTimetable = (timetable, startIndex = 0, baseRuns = []) => (
  timetable.reduce((acc, row, index) => {
    const isFirst = index === 0;
    const isLast = index === timetable.length - 1;
    if (index < startIndex) return [...acc, row];

    const rawDwell = isFirst || isLast ? 0 : Math.max(0, Math.round(row.dwell));
    const stops = rawDwell > 0
      ? true
      : (typeof row.stops === 'boolean' ? row.stops : true);
    const dwell = stops ? rawDwell : 0;
    const reserveTime = isFirst
      ? 0
      : Math.max(0, Math.round(row.reserveTime ?? 0));
    const sectionStops = isFirst
      ? 0
      : Math.max(0, Math.round(row.sectionStops ?? 0));
    const run = isFirst ? 0 : Math.max(0, Math.round((baseRuns[index] ?? 1) + reserveTime));
    const arrival = isFirst
      ? row.arrival
      : formatTime(parseTime(acc[index - 1].arrival) + acc[index - 1].dwell + run);

    return [...acc, { arrival, reserveTime, dwell, stops, sectionStops }];
  }, /** @type {TimetableRow[]} */ ([]))
);

/**
 * Recalculate a group's timetable from its route sections, stop flags, section
 * stops, reserve times and train dynamics. This is the single source of truth
 * for timetable arithmetic, shared by schema normalization and domain mutations.
 * @param {Network} network
 * @param {TrainGroup} train
 * @param {TimetableRow[]} [rows]
 * @param {number} [startIndex]
 * @returns {TimetableRow[]}
 */
export const recalculateTrainTimetable = (network, train, rows = train.timetable, startIndex = 0) => {
  const geometry = getPathGeometry(network, train.route);
  if (!geometry) throw new RangeError(`Invalid route for train "${train.id}"`);
  const { acceleration, deceleration } = getTrainDynamics(train);
  const baseRunDetails = getRouteBaseRunDetails(
    geometry.sections,
    rows,
    acceleration,
    deceleration,
  );
  const baseRuns = allocateBaseRuns(baseRunDetails, getStopFlags(rows));
  return recalculateTimetable(rows, startIndex, baseRuns);
};

/**
 * @param {Network} network
 * @param {PathLeg[]} route
 * @param {string} startTime
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @returns {TimetableRow[]}
 */
export const createEstimatedTimetable = (
  network,
  route,
  startTime,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
) => {
  const geometry = getPathGeometry(network, route);
  if (!geometry) throw new RangeError('Invalid train route');
  const baseRuns = geometry.stations.map((_, index) => (
    index === 0
      ? 0
      : estimateSectionRunningTimeDetails(
        geometry.sections[index - 1],
        acceleration,
        deceleration,
      ).minutes
  ));
  const initial = geometry.stations.map(() => ({
    arrival: startTime,
    reserveTime: 0,
    dwell: 0,
    stops: true,
    sectionStops: 0,
  }));
  return recalculateTimetable(initial, 0, baseRuns);
};

/**
 * @param {Network} network
 * @param {TrainGroup} train
 * @returns {TimetableProjectionRow[]}
 */
export const projectTimetableRows = (network, train) => {
  const geometry = getPathGeometry(network, train.route);
  if (!geometry) throw new RangeError(`Invalid route for train "${train.id}"`);
  const { acceleration, deceleration } = getTrainDynamics(train);
  const stopFlags = getStopFlags(train.timetable);
  const baseRunDetails = getRouteBaseRunDetails(
    geometry.sections,
    train.timetable,
    acceleration,
    deceleration,
  );
  const allocatedRuns = allocateBaseRuns(baseRunDetails, stopFlags);
  return geometry.stations.map((station, index) => {
    const row = train.timetable[index];
    if (!row) throw new RangeError(`Missing timetable row ${index} for train "${train.id}"`);
    const { seconds: calculatedRunSeconds } = baseRunDetails[index];
    const allocatedRun = allocatedRuns[index] ?? 0;
    const reserveTime = index === 0 ? 0 : row.reserveTime ?? 0;
    const run = index === 0 ? 0 : allocatedRun + reserveTime;
    const departure = formatTime(parseTime(row.arrival) + row.dwell);
    return {
      station,
      row,
      allocatedRun,
      calculatedRunSeconds,
      run,
      departure,
    };
  });
};

/**
 * Expand a train service into absolute timeline points along its full route.
 * @param {Network} network
 * @param {ExpandedTrainService} service
 * @returns {(TimetableProjectionRow & { arrivalMinute: number, departureMinute: number })[]}
 */
const projectServiceTimeline = (network, service) => {
  const rows = projectTimetableRows(network, service);
  const startMinute = typeof service.serviceStartMinute === 'number'
    ? service.serviceStartMinute
    : parseTime(rows[0].row.arrival);
  /** @type {(TimetableProjectionRow & { arrivalMinute: number, departureMinute: number })[]} */
  const points = [];
  let previousDeparture = startMinute;
  rows.forEach((item, index) => {
    const arrivalMinute = index === 0 ? startMinute : previousDeparture + item.run;
    const departureMinute = arrivalMinute + item.row.dwell;
    points.push({ ...item, arrivalMinute, departureMinute });
    previousDeparture = departureMinute;
  });
  return points;
};

/**
 * Project a service onto the geometry of a reference route. Only contiguous
 * runs of route sections belonging to the reference are returned; flags mark
 * continuation beyond the graph on either side.
 * @param {Network} network
 * @param {PathLeg[]} referenceRoute
 * @param {ExpandedTrainService} service
 * @returns {RouteServiceSegment[]}
 */
export const projectServiceOnRoute = (network, referenceRoute, service) => {
  const referenceGeometry = getRouteGeometry(network, referenceRoute);
  const serviceGeometry = getPathGeometry(network, service.route);
  if (!referenceGeometry || !serviceGeometry) return [];
  const referenceSectionIds = new Set(referenceGeometry.sections.map((section) => section.id));
  const referenceDistanceByStation = new Map(
    referenceGeometry.stations.map((station, index) => (
      [station.id, referenceGeometry.stationDistances[index]]
    )),
  );
  const points = projectServiceTimeline(network, service);
  if (points.length !== serviceGeometry.stations.length) return [];

  const legsOnReference = serviceGeometry.sections.map((section) => (
    referenceSectionIds.has(section.id)
  ));
  /** @type {RouteServiceSegment[]} */
  const segments = [];

  /** @param {number} start @param {number} end */
  const pushSegment = (start, end) => {
    const segmentPoints = points.slice(start, end + 2).map((point) => ({
      ...point,
      routeDistanceKm: referenceDistanceByStation.get(point.station.id) ?? 0,
    }));
    segments.push({
      points: segmentPoints,
      continuesBefore: start > 0,
      continuesAfter: end < legsOnReference.length - 1,
    });
  };

  let runStart = -1;
  for (let index = 0; index < legsOnReference.length; index += 1) {
    if (legsOnReference[index]) {
      if (runStart < 0) runStart = index;
    } else if (runStart >= 0) {
      pushSegment(runStart, index - 1);
      runStart = -1;
    }
  }
  if (runStart >= 0) pushSegment(runStart, legsOnReference.length - 1);
  return segments;
};

/** @param {Network} network @returns {InfrastructureStats} */
export const calculateInfrastructureStats = (network) => {
  const totalDistance = network.sections.reduce(
    (sum, section) => sum + section.distanceKm,
    0,
  );
  const maxSpeed = network.sections.length > 0
    ? Math.max(...network.sections.map((section) => section.speedKmh))
    : 0;
  return {
    totalDistance,
    sectionCount: network.sections.length,
    maxSpeed,
  };
};

/** @param {TimetableProjectionRow[]} rows @returns {TimetableSummary} */
export const calculateTimetableSummary = (rows) => {
  const totalDwell = rows.slice(1, -1).reduce((sum, { row }) => sum + row.dwell, 0);
  const totalRun = rows.slice(1).reduce((sum, { run }) => sum + run, 0);
  return {
    departure: rows[0].departure,
    arrival: rows[rows.length - 1].row.arrival,
    journeyMinutes: totalRun + totalDwell,
    totalDwell,
  };
};

/**
 * @param {Network} network
 * @param {string} fromStationId
 * @param {string} toStationId
 * @returns {boolean}
 */
const hasSectionBetween = (network, fromStationId, toStationId) => (
  network.sections.some((section) => (
    (section.fromStationId === fromStationId && section.toStationId === toStationId)
    || (section.fromStationId === toStationId && section.toStationId === fromStationId)
  ))
);

/**
 * @param {string[]} left
 * @param {string[]} right
 * @returns {boolean}
 */
const sameLineNumbers = (left, right) => (
  left.length === right.length && left.every((line, index) => line === right[index])
);

/**
 * Recompute every section's line numbers from its two endpoint stations.
 * @param {Station[]} stations
 * @param {Section[]} sections
 * @returns {Section[]}
 */
const syncSectionLines = (stations, sections) => {
  const stationById = new Map(stations.map((station) => [station.id, station]));
  return sections.map((section) => {
    const from = stationById.get(section.fromStationId);
    const to = stationById.get(section.toStationId);
    const lines = getCommonLineNumbers(from?.lines, to?.lines);
    const currentLines = Array.isArray(section.lines) ? section.lines : [];
    return sameLineNumbers(currentLines, lines) ? section : { ...section, lines };
  });
};

/**
 * @param {Network} network
 * @param {{
 *   id: string,
 *   name: string,
 *   tracks: number,
 *   lines?: string[],
 * }} input
 * @returns {Network}
 */
export const addStation = (network, { id, name, tracks, lines = [] }) => {
  if (!isNonEmptyString(id) || !isNonEmptyString(name)) return network;
  const stationId = id.trim();
  if (network.stations.some((station) => station.id === stationId)) return network;
  if (network.sections.some((section) => section.id === stationId)) return network;
  if (!isValidTracks(tracks)) return network;
  if (!isValidLineNumbers(lines)) return network;
  /** @type {Station} */
  const station = {
    id: stationId,
    name: name.trim(),
    tracks,
    lines: normalizeLineNumbers(lines),
  };
  return { ...network, stations: [...network.stations, station] };
};

/**
 * @param {Network} network
 * @param {{
 *   id: string,
 *   fromStationId: string,
 *   toStationId: string,
 *   distanceKm: number,
 *   speedKmh: number,
 *   tracks: number,
 * }} input
 * @returns {Network}
 */
export const addSection = (network, {
  id,
  fromStationId,
  toStationId,
  distanceKm,
  speedKmh,
  tracks,
}) => {
  if (!isNonEmptyString(id) || !isNonEmptyString(fromStationId)
    || !isNonEmptyString(toStationId)) return network;
  const sectionId = id.trim();
  const fromId = fromStationId.trim();
  const toId = toStationId.trim();
  if (fromId === toId) return network;
  if (network.sections.some((section) => section.id === sectionId)) return network;
  if (network.stations.some((station) => station.id === sectionId)) return network;
  const fromStation = network.stations.find((station) => station.id === fromId);
  const toStation = network.stations.find((station) => station.id === toId);
  if (!fromStation || !toStation) return network;
  if (hasSectionBetween(network, fromId, toId)) return network;
  if (!isFiniteNumber(distanceKm) || distanceKm <= 0) return network;
  if (!isFiniteNumber(speedKmh) || speedKmh < 1) return network;
  if (!isValidTracks(tracks)) return network;
  const roundedDistance = Number(distanceKm.toFixed(1));
  if (roundedDistance <= 0) return network;

  /** @type {Section} */
  const section = {
    id: sectionId,
    fromStationId: fromId,
    toStationId: toId,
    distanceKm: roundedDistance,
    speedKmh: Math.round(speedKmh),
    tracks,
    lines: getCommonLineNumbers(fromStation.lines, toStation.lines),
  };
  return { ...network, sections: [...network.sections, section] };
};

/**
 * Add a station and connect it to an existing station with a new section.
 * @param {Network} network
 * @param {{
 *   stationId: string,
 *   stationName: string,
 *   stationTracks: number,
 *   stationLines?: string[],
 *   sectionId: string,
 *   connectToStationId: string,
 *   distanceKm: number,
 *   speedKmh: number,
 *   sectionTracks: number,
 * }} input
 * @returns {Network}
 */
export const addStationWithSection = (network, {
  stationId,
  stationName,
  stationTracks,
  stationLines = [],
  sectionId,
  connectToStationId,
  distanceKm,
  speedKmh,
  sectionTracks,
}) => {
  if (!isNonEmptyString(stationId) || !isNonEmptyString(stationName)) return network;
  if (!isNonEmptyString(sectionId) || !isNonEmptyString(connectToStationId)) return network;
  const newStationId = stationId.trim();
  const newSectionId = sectionId.trim();
  const existingStationId = connectToStationId.trim();
  if (newStationId === newSectionId) return network;
  if (network.stations.some((station) => station.id === newStationId)) return network;
  if (network.stations.some((station) => station.id === newSectionId)) return network;
  if (network.sections.some((section) => section.id === newStationId)) return network;
  const existingStation = network.stations.find((station) => station.id === existingStationId);
  if (!existingStation) return network;
  if (network.sections.some((section) => section.id === newSectionId)) return network;
  if (!isValidTracks(stationTracks)) return network;
  if (!isValidLineNumbers(stationLines)) return network;
  if (!isFiniteNumber(distanceKm) || distanceKm <= 0) return network;
  if (!isFiniteNumber(speedKmh) || speedKmh < 1) return network;
  if (!isValidTracks(sectionTracks)) return network;
  const roundedDistance = Number(distanceKm.toFixed(1));
  if (roundedDistance <= 0) return network;

  const lines = normalizeLineNumbers(stationLines);
  /** @type {Station} */
  const station = {
    id: newStationId,
    name: stationName.trim(),
    tracks: stationTracks,
    lines,
  };
  /** @type {Section} */
  const section = {
    id: newSectionId,
    fromStationId: existingStationId,
    toStationId: newStationId,
    distanceKm: roundedDistance,
    speedKmh: Math.round(speedKmh),
    tracks: sectionTracks,
    lines: getCommonLineNumbers(existingStation.lines, lines),
  };
  return {
    ...network,
    stations: [...network.stations, station],
    sections: [...network.sections, section],
  };
};

/**
 * Keep the longest remaining contiguous run of route legs after some sections
 * are removed, preferring the origin side on ties. Returns an empty route when
 * no legs remain.
 * @param {PathLeg[]} route
 * @param {Set<string>} removedSectionIds
 * @returns {PathLeg[]}
 */
const keepLongestRouteRun = (route, removedSectionIds) => {
  /** @type {PathLeg[][]} */
  const runs = [];
  /** @type {PathLeg[]} */
  let current = [];
  for (const leg of route) {
    if (removedSectionIds.has(leg.sectionId)) {
      if (current.length > 0) runs.push(current);
      current = [];
    } else {
      current.push(leg);
    }
  }
  if (current.length > 0) runs.push(current);
  /** @type {PathLeg[]} */
  let best = [];
  for (const run of runs) {
    if (run.length > best.length) best = run;
  }
  return best;
};

/**
 * Drop removed sections from train routes. Affected trains keep the longest
 * remaining contiguous part of their route and have their timetable rebuilt;
 * only trains with no sections left are removed.
 * @param {Network} network
 * @param {Set<string>} removedSectionIds
 * @returns {TrainGroup[]}
 */
const retainTrainGroupsAfterSectionRemoval = (network, removedSectionIds) => {
  /** @type {TrainGroup[]} */
  const nextTrainGroups = [];
  for (const train of network.trainGroups) {
    if (!train.route.some((leg) => removedSectionIds.has(leg.sectionId))) {
      nextTrainGroups.push(train);
      continue;
    }
    const remainingRoute = normalizePath(keepLongestRouteRun(train.route, removedSectionIds));
    if (remainingRoute.length === 0) continue;
    nextTrainGroups.push({
      ...train,
      route: remainingRoute,
      timetable: createRouteTimetable(
        network,
        train,
        remainingRoute,
        train.timetable[0]?.arrival ?? '00:00',
        train.route,
      ),
    });
  }
  return nextTrainGroups;
};

/**
 * Remove a line from the network. Stations assigned only to this line are
 * removed together with their attached sections; stations shared with other
 * lines keep their other lines. Train routes are shortened to their longest
 * remaining connected part; trains with no route left are removed.
 * @param {Network} network
 * @param {string} line
 * @returns {Network}
 */
export const deleteLine = (network, line) => {
  if (!isNonEmptyString(line)) return network;
  const normalizedLine = normalizeLineNumbers([line])[0];
  if (!normalizedLine) return network;
  const hasLine = network.stations.some((station) => (
    normalizeLineNumbers(station.lines ?? []).includes(normalizedLine)
  ));
  if (!hasLine) return network;

  const removedStationIds = new Set();
  /** @type {Station[]} */
  const nextStations = [];
  for (const station of network.stations) {
    const lines = normalizeLineNumbers(station.lines ?? []);
    if (!lines.includes(normalizedLine)) {
      nextStations.push(station);
      continue;
    }
    const remainingLines = lines.filter((item) => item !== normalizedLine);
    if (remainingLines.length === 0) {
      removedStationIds.add(station.id);
      continue;
    }
    nextStations.push({ ...station, lines: remainingLines });
  }

  const removedSectionIds = new Set(
    network.sections
      .filter((section) => (
        removedStationIds.has(section.fromStationId)
        || removedStationIds.has(section.toStationId)
      ))
      .map((section) => section.id),
  );
  const nextSections = syncSectionLines(
    nextStations,
    network.sections.filter((section) => !removedSectionIds.has(section.id)),
  );
  return {
    ...network,
    stations: nextStations,
    sections: nextSections,
    trainGroups: removedSectionIds.size > 0
      ? retainTrainGroupsAfterSectionRemoval(network, removedSectionIds)
      : network.trainGroups,
  };
};

/**
 * Remove a station and every section attached to it. Train routes are shortened
 * to their longest remaining connected part; trains with no route left are
 * removed.
 * @param {Network} network
 * @param {string} stationId
 * @returns {Network}
 */
export const deleteStation = (network, stationId) => {
  if (!network.stations.some((station) => station.id === stationId)) return network;
  if (network.stations.length <= 1) return network;
  const removedSectionIds = new Set(
    network.sections
      .filter((section) => (
        section.fromStationId === stationId || section.toStationId === stationId
      ))
      .map((section) => section.id),
  );
  return {
    ...network,
    stations: network.stations.filter((station) => station.id !== stationId),
    sections: network.sections.filter((section) => !removedSectionIds.has(section.id)),
    trainGroups: retainTrainGroupsAfterSectionRemoval(network, removedSectionIds),
  };
};

/**
 * Remove a section. Train routes are shortened to their longest remaining
 * connected part; trains with no route left are removed.
 * @param {Network} network
 * @param {string} sectionId
 * @returns {Network}
 */
export const deleteSection = (network, sectionId) => {
  if (!network.sections.some((section) => section.id === sectionId)) return network;
  const removedSectionIds = new Set([sectionId]);
  return {
    ...network,
    sections: network.sections.filter((section) => section.id !== sectionId),
    trainGroups: retainTrainGroupsAfterSectionRemoval(network, removedSectionIds),
  };
};

/**
 * @param {Network} network
 * @param {string} stationId
 * @param {StationPatch} patch
 * @returns {Network}
 */
export const updateStation = (network, stationId, patch) => {
  const target = network.stations.find((station) => station.id === stationId);
  if (!target) return network;
  if ('name' in patch && !isNonEmptyString(patch.name)) return network;
  if ('tracks' in patch && !isValidTracks(patch.tracks)) return network;
  if ('lines' in patch && !isValidLineNumbers(patch.lines)) return network;

  const nextStations = network.stations.map((station) => (
    station.id !== stationId
      ? station
      : {
        ...station,
        name: isNonEmptyString(patch.name) ? patch.name.trim() : station.name,
        tracks: isValidTracks(patch.tracks) ? patch.tracks : station.tracks,
        lines: Array.isArray(patch.lines)
          ? normalizeLineNumbers(patch.lines)
          : (Array.isArray(station.lines) ? station.lines : []),
      }
  ));
  const nextSections = syncSectionLines(nextStations, network.sections);
  return { ...network, stations: nextStations, sections: nextSections };
};

/**
 * @param {Network} network
 * @param {string} sectionId
 * @param {SectionPatch} patch
 * @returns {Network}
 */
export const updateSection = (network, sectionId, patch) => {
  const target = network.sections.find((section) => section.id === sectionId);
  if (!target) return network;
  if ('distanceKm' in patch && (!isFiniteNumber(patch.distanceKm) || patch.distanceKm <= 0)) {
    return network;
  }
  if ('speedKmh' in patch && (!isFiniteNumber(patch.speedKmh) || patch.speedKmh < 1)) {
    return network;
  }
  if ('tracks' in patch && !isValidTracks(patch.tracks)) return network;

  const nextDistanceKm = isFiniteNumber(patch.distanceKm)
    ? Number(patch.distanceKm.toFixed(1))
    : target.distanceKm;
  const nextSpeedKmh = isFiniteNumber(patch.speedKmh)
    ? Math.round(patch.speedKmh)
    : target.speedKmh;
  if (nextDistanceKm <= 0) return network;
  const nextTracks = isValidTracks(patch.tracks) ? patch.tracks : target.tracks;
  const timingChanged = nextDistanceKm !== target.distanceKm || nextSpeedKmh !== target.speedKmh;

  const nextSections = network.sections.map((section) => (
    section.id !== sectionId
      ? section
      : {
        ...section,
        distanceKm: nextDistanceKm,
        speedKmh: nextSpeedKmh,
        tracks: nextTracks,
      }
  ));
  const nextNetwork = { ...network, sections: nextSections };
  if (!timingChanged) return nextNetwork;

  const nextTrainGroups = nextNetwork.trainGroups.map((train) => ({
    ...train,
    timetable: recalculateTrainTimetable(nextNetwork, train, train.timetable),
  }));
  return { ...nextNetwork, trainGroups: nextTrainGroups };
};

/**
 * @param {Network} network
 * @param {TrainGroup} train
 * @param {PathLeg[]} nextRoute
 * @param {string} startTime
 * @param {PathLeg[]} [oldRoute]
 * @returns {TimetableRow[]}
 */
const createRouteTimetable = (
  network,
  train,
  nextRoute,
  startTime,
  oldRoute = train.route,
) => {
  const oldGeometry = getPathGeometry(network, oldRoute);
  const nextGeometry = getPathGeometry(network, nextRoute);
  if (!oldGeometry || !nextGeometry) throw new RangeError('Invalid train route');
  const oldRowsByStationId = new Map(
    oldGeometry.stations.map((station, index) => [station.id, train.timetable[index]]),
  );
  const oldIndicesByStationId = new Map(
    oldGeometry.stations.map((station, index) => [station.id, index]),
  );

  const rows = nextGeometry.stations.map((station, index) => {
    const previous = oldRowsByStationId.get(station.id);
    const previousIndex = oldIndicesByStationId.get(station.id);
    const wasBoundary = previousIndex === 0
      || previousIndex === oldGeometry.stations.length - 1;
    const isBoundary = index === 0 || index === nextGeometry.stations.length - 1;
    return {
      arrival: index === 0 ? (previous?.arrival ?? startTime) : '',
      reserveTime: index === 0 ? 0 : (previous?.reserveTime ?? 0),
      dwell: isBoundary
        ? 0
        : previous && !wasBoundary
          ? previous.dwell
          : 1,
      stops: typeof previous?.stops === 'boolean' ? previous.stops : true,
      sectionStops: index === 0 ? 0 : (previous?.sectionStops ?? 0),
    };
  });

  return recalculateTrainTimetable(network, { ...train, route: nextRoute, timetable: rows });
};

/**
 * @param {Network} network
 * @param {string} trainId
 * @param {PathLeg[]} route
 * @returns {Network}
 */
export const setTrainRoute = (network, trainId, route) => {
  const train = network.trainGroups.find((item) => item.id === trainId);
  if (!train || !train.timetable[0]) return network;
  if (!getSimplePathGeometry(network, route)) return network;
  const nextRoute = normalizePath(route);
  const nextTrain = {
    ...train,
    route: nextRoute,
    timetable: createRouteTimetable(
      network,
      train,
      nextRoute,
      train.timetable[0].arrival,
      train.route,
    ),
  };
  return {
    ...network,
    trainGroups: network.trainGroups.map((item) => (
      item.id === trainId ? nextTrain : item
    )),
  };
};

/**
 * @param {Network} network
 * @param {string} trainId
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @returns {Network}
 */
export const updateTrainRoute = (network, trainId, originStationId, terminusStationId) => {
  const train = network.trainGroups.find((item) => item.id === trainId);
  if (!train) return network;
  const nextRoute = trimRoute(network, train.route, originStationId, terminusStationId)
    ?? findRouteBetweenStations(network, originStationId, terminusStationId);
  if (!nextRoute) return network;
  return setTrainRoute(network, trainId, nextRoute);
};

/**
 * @param {Network} network
 * @param {{ id: string, name: string, startTime: string, serviceCount: number, intervalMinutes: number, acceleration?: number, deceleration?: number, route: PathLeg[] }} input
 * @returns {Network}
 */
export const addTrainGroup = (network, {
  id,
  name,
  startTime,
  serviceCount,
  intervalMinutes,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  route,
}) => {
  if (!isNonEmptyString(id)) throw new TypeError('Train group id is required');
  if (network.trainGroups.some((group) => group.id === id)) {
    throw new RangeError(`Train group "${id}" already exists`);
  }
  if (!isValidGroupName(name)) throw new TypeError('Train group name is required');
  if (!isValidServiceCount(serviceCount)) {
    throw new RangeError(`Train group service count must be between 1 and ${MAX_GROUP_SERVICES}`);
  }
  if (!isValidIntervalMinutes(intervalMinutes)) {
    throw new RangeError(`Train group interval must be between 1 and ${MAX_GROUP_INTERVAL_MINUTES} minutes`);
  }
  if (!isValidAcceleration(acceleration)) {
    throw new RangeError('Train group acceleration must be at least 0.1 m/s²');
  }
  if (!isValidDeceleration(deceleration)) {
    throw new RangeError('Train group deceleration must be at least 0.1 m/s²');
  }
  parseTime(startTime);
  if (!getSimplePathGeometry(network, route)) {
    throw new RangeError('Train group route must be a valid path of at least one section');
  }
  const normalizedRoute = normalizePath(route);

  return {
    ...network,
    trainGroups: [
      ...network.trainGroups,
      {
        id,
        name: name.trim(),
        route: normalizedRoute,
        serviceCount,
        intervalMinutes,
        acceleration,
        deceleration,
        timetable: createEstimatedTimetable(
          network,
          normalizedRoute,
          startTime,
          acceleration,
          deceleration,
        ),
      },
    ],
  };
};

/** @param {TrainGroup[]} trainGroups @returns {ExpandedTrainService[]} */
export const expandTrainGroups = (trainGroups) => trainGroups.flatMap((group) => (
  Array.from({ length: group.serviceCount }, (_, index) => {
    const offsetMinutes = group.intervalMinutes * index;
    return {
      ...group,
      groupId: group.id,
      id: `${group.id}-service-${index + 1}`,
      name: index === 0 ? group.name : `${group.name} ${index + 1}`,
      serviceStartMinute: parseTime(group.timetable[0].arrival) + offsetMinutes,
      timetable: group.timetable.map((row) => ({
        ...row,
        arrival: formatTime(parseTime(row.arrival) + offsetMinutes),
      })),
    };
  })
));

/** @param {Network} network @param {string} trainId @param {TrainGroupPatch} patch @returns {Network} */
export const updateTrainGroup = (network, trainId, patch) => {
  if ('name' in patch && !isValidGroupName(patch.name)) return network;
  if ('serviceCount' in patch && !isValidServiceCount(patch.serviceCount)) return network;
  if ('intervalMinutes' in patch && !isValidIntervalMinutes(patch.intervalMinutes)) return network;
  if ('acceleration' in patch && !isValidAcceleration(patch.acceleration)) return network;
  if ('deceleration' in patch && !isValidDeceleration(patch.deceleration)) return network;
  if (!network.trainGroups.some((group) => group.id === trainId)) return network;

  return {
    ...network,
    trainGroups: network.trainGroups.map((group) => {
      if (group.id !== trainId) return group;
      const normalizedPatch = {
        ...patch,
        ...(isValidGroupName(patch.name) ? { name: patch.name.trim() } : {}),
      };
      const nextGroup = { ...group, ...normalizedPatch };
      if ('acceleration' in patch || 'deceleration' in patch) {
        return {
          ...nextGroup,
          timetable: recalculateTrainTimetable(network, nextGroup, group.timetable),
        };
      }
      return nextGroup;
    }),
  };
};

/** @param {Network} network @param {string} trainId @returns {Network} */
export const deleteTrainGroup = (network, trainId) => ({
  ...network,
  trainGroups: network.trainGroups.filter((train) => train.id !== trainId),
});

/** @param {Network} network @param {string} trainId @returns {Network} */
export const reverseTrain = (network, trainId) => {
  const train = network.trainGroups.find((item) => item.id === trainId);
  if (!train) return network;
  const nextRoute = [...train.route].reverse().map((leg) => ({
    sectionId: leg.sectionId,
    fromStationId: leg.toStationId,
    toStationId: leg.fromStationId,
  }));
  const count = train.timetable.length;
  const startArrival = train.timetable[count - 1].arrival;
  const reversedRows = train.timetable
    .slice()
    .reverse()
    .map((row, index) => {
      const previous = index === 0 ? null : train.timetable[count - index];
      return {
        arrival: index === 0 ? startArrival : '',
        reserveTime: index === 0 ? 0 : (previous?.reserveTime ?? 0),
        dwell: index === 0 || index === count - 1 ? 0 : row.dwell,
        stops: typeof row.stops === 'boolean' ? row.stops : true,
        sectionStops: index === 0 ? 0 : (previous?.sectionStops ?? 0),
      };
    });
  const nextTrain = {
    ...train,
    route: nextRoute,
    timetable: recalculateTrainTimetable(
      network,
      { ...train, route: nextRoute, timetable: reversedRows },
    ),
  };
  return {
    ...network,
    trainGroups: network.trainGroups.map((item) => (
      item.id === trainId ? nextTrain : item
    )),
  };
};

/**
 * @param {Network} network
 * @param {string} trainId
 * @param {string} departureTime
 * @returns {Network}
 */
export const updateTrainDeparture = (network, trainId, departureTime) => {
  parseTime(departureTime);
  if (!network.trainGroups.some((train) => train.id === trainId)) return network;
  return {
    ...network,
    trainGroups: network.trainGroups.map((train) => {
      if (train.id !== trainId) return train;
      const updated = train.timetable.map((row, index) => (
        index === 0 ? { ...row, arrival: departureTime } : row
      ));
      return { ...train, timetable: recalculateTrainTimetable(network, train, updated) };
    }),
  };
};

/**
 * @param {Network} network
 * @param {string} trainId
 * @param {number} rowIndex
 * @param {TimetableRowPatch} patch
 * @returns {Network}
 */
export const updateTimetableRow = (network, trainId, rowIndex, patch) => {
  const hasDwell = 'dwell' in patch;
  const hasReserveTime = 'reserveTime' in patch;
  const hasStops = 'stops' in patch;
  const hasSectionStops = 'sectionStops' in patch;
  const dwellValue = patch.dwell;
  const reserveTimeValue = patch.reserveTime;
  const stopsValue = patch.stops;
  const sectionStopsValue = patch.sectionStops;
  let changed = false;

  const trainGroups = network.trainGroups.map((train) => {
    if (train.id !== trainId) return train;
    if (rowIndex < 0 || rowIndex >= train.timetable.length) return train;

    const isFirst = rowIndex === 0;
    const isLast = rowIndex === train.timetable.length - 1;
    if (hasDwell && (
      isFirst
      || isLast
      || typeof dwellValue !== 'number'
      || !Number.isInteger(dwellValue)
      || dwellValue < 0
    )) {
      return train;
    }
    if (hasReserveTime && (
      isFirst
      || typeof reserveTimeValue !== 'number'
      || !Number.isInteger(reserveTimeValue)
      || reserveTimeValue < 0
    )) {
      return train;
    }
    if (hasStops && typeof stopsValue !== 'boolean') {
      return train;
    }
    if (hasSectionStops && (
      isFirst
      || typeof sectionStopsValue !== 'number'
      || !Number.isInteger(sectionStopsValue)
      || sectionStopsValue < 0
    )) {
      return train;
    }

    /** @type {TimetableRowPatch} */
    const validPatch = {};
    if (typeof dwellValue === 'number') validPatch.dwell = dwellValue;
    if (typeof reserveTimeValue === 'number') validPatch.reserveTime = reserveTimeValue;
    if (typeof stopsValue === 'boolean') validPatch.stops = stopsValue;
    if (typeof sectionStopsValue === 'number') validPatch.sectionStops = sectionStopsValue;

    const updated = train.timetable.map((row, index) => {
      if (index !== rowIndex) return row;
      let dwell = validPatch.dwell ?? row.dwell;
      let stops = validPatch.stops ?? (row.stops ?? true);
      if (validPatch.dwell !== undefined && validPatch.dwell > 0) {
        stops = true;
      } else if (validPatch.stops === false) {
        dwell = 0;
      } else if (dwell > 0) {
        stops = true;
      }
      return {
        ...row,
        ...(validPatch.reserveTime !== undefined ? { reserveTime: validPatch.reserveTime } : {}),
        ...(validPatch.sectionStops !== undefined ? { sectionStops: validPatch.sectionStops } : {}),
        dwell: stops ? dwell : 0,
        stops,
      };
    });

    const needsRecalc = hasReserveTime || hasDwell || hasStops || hasSectionStops;
    changed = true;
    return {
      ...train,
      timetable: needsRecalc
        ? recalculateTrainTimetable(network, train, updated, rowIndex)
        : updated,
    };
  });

  if (!changed) return network;
  return { ...network, trainGroups };
};
