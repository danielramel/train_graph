import { formatTime, parseTime } from './utils.js';
import {
  DEFAULT_ACCELERATION,
  DEFAULT_DECELERATION,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';
import { calculateSectionRunningTime } from './runningTime.js';
import {
  isFiniteNumber,
  isNonEmptyString,
  isValidAcceleration,
  isValidDeceleration,
  isValidGroupName,
  isValidIntervalMinutes,
  isValidServiceCount,
  isValidTracks,
} from './validation.js';

/** @typedef {import('./types.js').ExpandedTrainService} ExpandedTrainService */
/** @typedef {import('./types.js').InfrastructureStats} InfrastructureStats */
/** @typedef {import('./types.js').Project} Project */
/** @typedef {import('./types.js').RunningTimeDetails} RunningTimeDetails */
/** @typedef {import('./types.js').RunningTimeOptions} RunningTimeOptions */
/** @typedef {import('./types.js').Station} Station */
/** @typedef {import('./types.js').StationPatch} StationPatch */
/** @typedef {import('./types.js').TimetableProjectionRow} TimetableProjectionRow */
/** @typedef {import('./types.js').TimetableRow} TimetableRow */
/** @typedef {import('./types.js').TimetableRowPatch} TimetableRowPatch */
/** @typedef {import('./types.js').TimetableSummary} TimetableSummary */
/** @typedef {import('./types.js').TrainGroup} TrainGroup */
/** @typedef {import('./types.js').TrainGroupPatch} TrainGroupPatch */

/** @param {Station[]} stations @param {1 | -1} direction @returns {Station[]} */
export const getTrainStations = (stations, direction) => (
  direction === -1 ? [...stations].reverse() : stations
);

/** @param {Station[]} stations @param {1 | -1} direction @param {string} originStationId @param {string} terminusStationId */
const getRouteBounds = (stations, direction, originStationId, terminusStationId) => {
  const directedStations = getTrainStations(stations, direction);
  const originIndex = directedStations.findIndex((station) => station.id === originStationId);
  const terminusIndex = directedStations.findIndex((station) => station.id === terminusStationId);
  if (originIndex < 0 || terminusIndex <= originIndex) return null;
  return { directedStations, originIndex, terminusIndex };
};

/** @param {Station[]} stations @param {TrainGroup} train @returns {Station[]} */
export const getTrainRoute = (stations, train) => {
  const bounds = getRouteBounds(
    stations,
    train.direction,
    train.originStationId,
    train.terminusStationId,
  );
  if (!bounds) throw new RangeError(`Invalid route for train "${train.id}"`);
  return bounds.directedStations.slice(bounds.originIndex, bounds.terminusIndex + 1);
};

/** @param {Station[]} stations @param {1 | -1} direction @returns {Station[]} */
export const getCalculationStations = (stations, direction) => {
  if (direction === 1) return stations;
  const reversed = [...stations].reverse();
  const maxDistance = stations[stations.length - 1].distance;
  return reversed.map((station, index) => ({
    ...station,
    distance: Number((maxDistance - station.distance).toFixed(4)),
    speed: index === reversed.length - 1 ? 0 : reversed[index + 1].speed,
  }));
};

/**
 * @param {Station[]} calcStations
 * @param {number} index
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {RunningTimeOptions} [options]
 * @returns {RunningTimeDetails}
 */
export const estimateRunningTimeDetails = (
  calcStations,
  index,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  options = {},
) => {
  if (index === 0) return { minutes: 0, seconds: 0 };
  const distance = Math.max(0, calcStations[index].distance - calcStations[index - 1].distance);
  const speed = calcStations[index - 1].speed;
  if (speed <= 0) throw new RangeError(`Invalid section speed at index ${index - 1}`);
  const movingStart = options.movingStart === true;
  const movingEnd = options.movingEnd === true;
  const stops = Math.max(0, Math.round(options.stops ?? 0));
  return calculateSectionRunningTime(
    distance,
    speed,
    acceleration,
    deceleration,
    movingStart,
    movingEnd,
    stops,
  );
};

/**
 * @param {Station[]} calcStations
 * @param {number} index
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {RunningTimeOptions} [options]
 * @returns {number}
 */
export const estimateRunningTime = (
  calcStations,
  index,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  options = {},
) => (
  estimateRunningTimeDetails(calcStations, index, acceleration, deceleration, options).minutes
);

/**
 * @param {Station[]} stations
 * @param {1 | -1} direction
 * @param {Station[]} route
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {boolean[]} [stopFlags]
 * @param {number[]} [sectionStops]
 * @returns {RunningTimeDetails[]}
 */
const getRouteBaseRunDetails = (
  stations,
  direction,
  route,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  stopFlags = [],
  sectionStops = [],
) => {
  const calcStations = getCalculationStations(stations, direction);
  const fullRoute = getTrainStations(stations, direction);
  const fullIndicesByStationId = new Map(
    fullRoute.map((station, index) => [station.id, index]),
  );
  return route.map((station, index) => (
    index === 0
      ? { minutes: 0, seconds: 0 }
      : estimateRunningTimeDetails(
        calcStations,
        fullIndicesByStationId.get(station.id) ?? 0,
        acceleration,
        deceleration,
        {
          movingStart: stopFlags[index - 1] === false,
          movingEnd: stopFlags[index] === false,
          stops: sectionStops[index] ?? 0,
        },
      )
  ));
};

/**
 * @param {Station[]} stations
 * @param {1 | -1} direction
 * @param {Station[]} route
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {boolean[]} [stopFlags]
 * @param {number[]} [sectionStops]
 * @returns {number[]}
 */
const getRouteBaseRuns = (
  stations,
  direction,
  route,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  stopFlags = [],
  sectionStops = [],
) => (
  getRouteBaseRunDetails(
    stations,
    direction,
    route,
    acceleration,
    deceleration,
    stopFlags,
    sectionStops,
  ).map(({ minutes }) => minutes)
);

/**
 * @param {TrainGroup | null | undefined} train
 * @returns {{ acceleration: number, deceleration: number }}
 */
const getTrainDynamics = (train) => ({
  acceleration: train?.acceleration ?? DEFAULT_ACCELERATION,
  deceleration: train?.deceleration ?? DEFAULT_DECELERATION,
});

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
      : Math.max(0, Math.round(row.reserveTime ?? row.extraRun ?? 0));
    const sectionStops = isFirst
      ? 0
      : Math.max(0, Math.round(row.sectionStops ?? 0));
    const run = isFirst ? 0 : Math.max(1, Math.round((baseRuns[index] ?? 1) + reserveTime));
    const arrival = isFirst
      ? row.arrival
      : formatTime(parseTime(acc[index - 1].arrival) + acc[index - 1].dwell + run);

    return [...acc, { arrival, reserveTime, dwell, stops, sectionStops }];
  }, /** @type {TimetableRow[]} */ ([]))
);

/**
 * Recalculate a group's timetable from its route, stop flags, section stops,
 * reserve times and train dynamics. This is the single source of truth for
 * timetable arithmetic, shared by schema normalization and domain mutations.
 * @param {Station[]} stations
 * @param {TrainGroup} train
 * @param {TimetableRow[]} [rows]
 * @param {number} [startIndex]
 * @returns {TimetableRow[]}
 */
export const recalculateTrainTimetable = (stations, train, rows = train.timetable, startIndex = 0) => {
  const route = getTrainRoute(stations, train);
  const { acceleration, deceleration } = getTrainDynamics(train);
  const baseRuns = getRouteBaseRuns(
    stations,
    train.direction,
    route,
    acceleration,
    deceleration,
    rows.map((row) => row.stops !== false),
    rows.map((row) => row.sectionStops ?? 0),
  );
  return recalculateTimetable(rows, startIndex, baseRuns);
};

/**
 * @param {Station[]} stations
 * @param {1 | -1} direction
 * @param {string} startTime
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @returns {TimetableRow[]}
 */
export const createEstimatedTimetable = (
  stations,
  direction,
  startTime,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
) => {
  const calcStations = getCalculationStations(stations, direction);
  const baseRuns = calcStations.map((_, index) => (
    estimateRunningTime(calcStations, index, acceleration, deceleration)
  ));
  const initial = calcStations.map(() => ({
    arrival: startTime,
    reserveTime: 0,
    dwell: 0,
    stops: true,
    sectionStops: 0,
  }));
  return recalculateTimetable(initial, 0, baseRuns);
};

/** @param {Station[]} stations @param {TrainGroup} train @returns {TimetableProjectionRow[]} */
export const projectTimetableRows = (stations, train) => {
  const route = getTrainRoute(stations, train);
  const { acceleration, deceleration } = getTrainDynamics(train);
  const baseRunDetails = getRouteBaseRunDetails(
    stations,
    train.direction,
    route,
    acceleration,
    deceleration,
    train.timetable.map((row) => row.stops !== false),
    train.timetable.map((row) => row.sectionStops ?? 0),
  );
  return route.map((station, index) => {
    const row = train.timetable[index];
    const { minutes: calculatedRun, seconds: calculatedRunSeconds } = baseRunDetails[index];
    const reserveTime = index === 0 ? 0 : row.reserveTime ?? row.extraRun ?? 0;
    const run = index === 0 ? 0 : calculatedRun + reserveTime;
    const departure = formatTime(parseTime(row.arrival) + row.dwell);
    return {
      station,
      row,
      calculatedRun,
      calculatedRunSeconds,
      run,
      departure,
    };
  });
};

/**
 * @param {Station[]} stations
 * @param {TrainGroup} train
 * @param {Station[]} nextRoute
 * @param {string} startTime
 * @param {Station[]} [oldRoute]
 * @returns {TimetableRow[]}
 */
const createRouteTimetable = (
  stations,
  train,
  nextRoute,
  startTime,
  oldRoute = getTrainRoute(stations, train),
) => {
  const oldRowsByStationId = new Map(
    oldRoute.map((station, index) => [station.id, train.timetable[index]]),
  );
  const oldIndicesByStationId = new Map(
    oldRoute.map((station, index) => [station.id, index]),
  );

  const rows = nextRoute.map((station, index) => {
    const previous = oldRowsByStationId.get(station.id);
    const previousIndex = oldIndicesByStationId.get(station.id);
    const wasBoundary = previousIndex === 0 || previousIndex === oldRoute.length - 1;
    const isBoundary = index === 0 || index === nextRoute.length - 1;
    return {
      arrival: index === 0 ? (previous?.arrival ?? startTime) : '',
      reserveTime: index === 0
        ? 0
        : (previous?.reserveTime ?? previous?.extraRun ?? 0),
      dwell: isBoundary
        ? 0
        : previous && !wasBoundary
          ? previous.dwell
          : 1,
      stops: typeof previous?.stops === 'boolean' ? previous.stops : true,
      sectionStops: index === 0 ? 0 : (previous?.sectionStops ?? 0),
    };
  });

  return recalculateTrainTimetable(stations, { ...train, timetable: rows });
};

/**
 * @param {Station[]} stations
 * @param {Station[]} nextStations
 * @param {TrainGroup} train
 * @param {Partial<TrainGroup>} [patch]
 * @returns {TrainGroup}
 */
const retimeTrain = (stations, nextStations, train, patch = {}) => {
  const oldRoute = getTrainRoute(stations, train);
  const nextTrain = { ...train, ...patch };
  const nextRoute = getTrainRoute(nextStations, nextTrain);
  return {
    ...nextTrain,
    timetable: createRouteTimetable(
      nextStations,
      nextTrain,
      nextRoute,
      train.timetable[0].arrival,
      oldRoute,
    ),
  };
};

/** @param {Station[]} stations @returns {InfrastructureStats} */
export const calculateInfrastructureStats = (stations) => {
  const totalDistance = stations[stations.length - 1].distance;
  const sectionCount = stations.length - 1;
  const maxSpeed = Math.max(...stations.slice(0, -1).map((station) => station.speed));
  return { totalDistance, sectionCount, maxSpeed };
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
 * @template T
 * @param {T[]} list
 * @param {number} index
 * @param {T} item
 * @returns {T[]}
 */
const insertAt = (list, index, item) => [
  ...list.slice(0, index),
  item,
  ...list.slice(index),
];

/**
 * @template T
 * @param {T[]} list
 * @param {number} index
 * @returns {T[]}
 */
const removeAt = (list, index) => [
  ...list.slice(0, index),
  ...list.slice(index + 1),
];

/** @param {Station[]} stations @param {string} previousLastId @returns {Station[]} */
const normalizeStationBoundaries = (stations, previousLastId) => {
  const originOffset = stations[0].distance;
  const lastIndex = stations.length - 1;
  const newLastStation = stations[lastIndex];
  const recoveredSpeed = newLastStation.speed;

  return stations.map((station, index) => {
    const shiftedDistance = index === 0
      ? 0
      : Number((station.distance - originOffset).toFixed(1));
    const speed = index === lastIndex
      ? 0
      : station.id === previousLastId
        ? recoveredSpeed
        : station.speed;
    return { ...station, distance: shiftedDistance, speed };
  });
};

/** @param {Project} project @param {{ id: string, name: string }} input @returns {Project} */
export const addStation = (project, { id, name }) => {
  const terminalIndex = project.stations.length - 1;
  const previousStation = project.stations[terminalIndex - 1];
  const terminalStation = project.stations[terminalIndex];
  const distance = Number(((previousStation.distance + terminalStation.distance) / 2).toFixed(1));

  const newStation = {
    id,
    name,
    distance,
    speed: previousStation.speed,
    tracks: previousStation.tracks,
    sectionTracks: previousStation.sectionTracks ?? 2,
  };

  const nextStations = insertAt(project.stations, terminalIndex, newStation);

  const nextTrains = project.trainGroups.map((train) => (
    retimeTrain(project.stations, nextStations, train)
  ));

  return { ...project, stations: nextStations, trainGroups: nextTrains };
};

/** @param {Project} project @param {string} stationId @returns {Project} */
export const deleteStation = (project, stationId) => {
  if (project.stations.length <= 2) return project;
  const stationIndex = project.stations.findIndex((station) => station.id === stationId);
  if (stationIndex < 0) return project;

  const previousLastId = project.stations[project.stations.length - 1].id;
  const nextStations = normalizeStationBoundaries(removeAt(project.stations, stationIndex), previousLastId);

  const nextTrains = project.trainGroups.map((train) => {
    const oldRoute = getTrainRoute(project.stations, train);
    let originStationId = train.originStationId;
    let terminusStationId = train.terminusStationId;
    if (stationId === originStationId) originStationId = oldRoute[1]?.id;
    if (stationId === terminusStationId) terminusStationId = oldRoute[oldRoute.length - 2]?.id;

    const directedStations = getTrainStations(nextStations, train.direction);
    let originIndex = directedStations.findIndex((station) => station.id === originStationId);
    let terminusIndex = directedStations.findIndex((station) => station.id === terminusStationId);
    if (originIndex === terminusIndex) {
      if (originIndex > 0) {
        originStationId = directedStations[originIndex - 1].id;
      } else if (terminusIndex < directedStations.length - 1) {
        terminusStationId = directedStations[terminusIndex + 1].id;
      }
    }

    if (!getRouteBounds(
      nextStations,
      train.direction,
      originStationId,
      terminusStationId,
    )) {
      originStationId = directedStations[0].id;
      terminusStationId = directedStations[directedStations.length - 1].id;
    }
    return retimeTrain(project.stations, nextStations, train, {
      originStationId,
      terminusStationId,
    });
  });

  return { ...project, stations: nextStations, trainGroups: nextTrains };
};

/** @param {Project} project @param {string} stationId @param {StationPatch} patch @returns {Project} */
export const updateStation = (project, stationId, patch) => {
  const targetIndex = project.stations.findIndex((station) => station.id === stationId);
  if (targetIndex < 0) return project;

  const isFirst = targetIndex === 0;
  const isLast = targetIndex === project.stations.length - 1;

  if ('name' in patch && !isNonEmptyString(patch.name)) {
    return project;
  }
  if ('tracks' in patch && !isValidTracks(patch.tracks)) {
    return project;
  }
  if ('sectionTracks' in patch && !isValidTracks(patch.sectionTracks)) {
    return project;
  }
  if ('speed' in patch && (isLast || !isFiniteNumber(patch.speed) || patch.speed < 1)) {
    return project;
  }
  if ('distance' in patch && (isFirst || !isFiniteNumber(patch.distance) || patch.distance < 0)) {
    return project;
  }

  const updatedStations = project.stations.map((station) => (
    station.id !== stationId
      ? station
      : {
        ...station,
        name: isNonEmptyString(patch.name) ? patch.name.trim() : station.name,
        tracks: isValidTracks(patch.tracks) ? patch.tracks : station.tracks,
        sectionTracks: typeof patch.sectionTracks === 'number' ? patch.sectionTracks : station.sectionTracks,
        speed: isFiniteNumber(patch.speed) ? Math.round(patch.speed) : station.speed,
        distance: isFiniteNumber(patch.distance) ? Number(patch.distance.toFixed(1)) : station.distance,
      }
  ));

  if (!('distance' in patch)) {
    if (!('speed' in patch)) return { ...project, stations: updatedStations };
    const nextTrains = project.trainGroups.map((train) => (
      retimeTrain(project.stations, updatedStations, train)
    ));
    return { ...project, stations: updatedStations, trainGroups: nextTrains };
  }

  const previousLastId = project.stations[project.stations.length - 1].id;
  const sorted = updatedStations
    .map((station, index) => ({ station, index }))
    .sort((left, right) => (left.station.distance - right.station.distance) || (left.index - right.index))
    .map(({ station }) => station);

  const nextStations = normalizeStationBoundaries(sorted, previousLastId);

  if (project.trainGroups.some((train) => !getRouteBounds(
    nextStations,
    train.direction,
    train.originStationId,
    train.terminusStationId,
  ))) return project;

  const nextTrains = project.trainGroups.map((train) => (
    retimeTrain(project.stations, nextStations, train)
  ));

  return { ...project, stations: nextStations, trainGroups: nextTrains };
};

/**
 * @param {Project} project
 * @param {{ id: string, name: string, startTime: string, serviceCount: number, intervalMinutes: number, acceleration?: number, deceleration?: number }} input
 * @returns {Project}
 */
export const addTrainGroup = (project, {
  id,
  name,
  startTime,
  serviceCount,
  intervalMinutes,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
}) => {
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

  return {
    ...project,
    trainGroups: [
      ...project.trainGroups,
      {
        id,
        name: name.trim(),
        direction: 1,
        originStationId: project.stations[0].id,
        terminusStationId: project.stations[project.stations.length - 1].id,
        serviceCount,
        intervalMinutes,
        acceleration,
        deceleration,
        timetable: createEstimatedTimetable(
          project.stations,
          1,
          startTime,
          acceleration,
          deceleration,
        ),
      },
    ],
  };
};

/**
 * @param {Project} project
 * @param {string} trainId
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @returns {Project}
 */
export const updateTrainRoute = (project, trainId, originStationId, terminusStationId) => {
  const train = project.trainGroups.find((item) => item.id === trainId);
  if (!train) return project;

  if (!getRouteBounds(
    project.stations,
    train.direction,
    originStationId,
    terminusStationId,
  )) return project;

  const nextTrain = retimeTrain(project.stations, project.stations, train, {
    originStationId,
    terminusStationId,
  });
  return {
    ...project,
    trainGroups: project.trainGroups.map((item) => (item.id === trainId ? nextTrain : item)),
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

/** @param {Project} project @param {string} trainId @param {TrainGroupPatch} patch @returns {Project} */
export const updateTrainGroup = (project, trainId, patch) => {
  if ('name' in patch && !isValidGroupName(patch.name)) return project;
  if ('serviceCount' in patch && !isValidServiceCount(patch.serviceCount)) return project;
  if ('intervalMinutes' in patch && !isValidIntervalMinutes(patch.intervalMinutes)) return project;
  if ('acceleration' in patch && !isValidAcceleration(patch.acceleration)) return project;
  if ('deceleration' in patch && !isValidDeceleration(patch.deceleration)) return project;

  return {
    ...project,
    trainGroups: project.trainGroups.map((group) => {
      if (group.id !== trainId) return group;
      const normalizedPatch = {
        ...patch,
        ...(isValidGroupName(patch.name) ? { name: patch.name.trim() } : {}),
      };
      if ('acceleration' in patch || 'deceleration' in patch) {
        return retimeTrain(project.stations, project.stations, group, normalizedPatch);
      }
      return { ...group, ...normalizedPatch };
    }),
  };
};

/** @param {Project} project @param {string} trainId @returns {Project} */
export const deleteTrainGroup = (project, trainId) => ({
  ...project,
  trainGroups: project.trainGroups.filter((train) => train.id !== trainId),
});

/** @param {Project} project @param {string} trainId @returns {Project} */
export const reverseTrain = (project, trainId) => ({
  ...project,
  trainGroups: project.trainGroups.map((train) => {
    if (train.id !== trainId) return train;
    /** @type {1 | -1} */
    const nextDirection = train.direction === 1 ? -1 : 1;
    const count = train.timetable.length;
    const startArrival = train.timetable[count - 1].arrival;
    const nextTrain = {
      ...train,
      direction: nextDirection,
      originStationId: train.terminusStationId,
      terminusStationId: train.originStationId,
    };

    const reversedRows = train.timetable
      .slice()
      .reverse()
      .map((row, index) => {
        const previous = index === 0 ? null : train.timetable[count - index];
        return {
          arrival: index === 0 ? startArrival : '',
          reserveTime: index === 0
            ? 0
            : (previous?.reserveTime ?? previous?.extraRun ?? 0),
          dwell: index === 0 || index === count - 1 ? 0 : row.dwell,
          stops: typeof row.stops === 'boolean' ? row.stops : true,
          sectionStops: index === 0 ? 0 : (previous?.sectionStops ?? 0),
        };
      });
    return {
      ...nextTrain,
      timetable: recalculateTrainTimetable(
        project.stations,
        { ...nextTrain, timetable: reversedRows },
      ),
    };
  }),
});

/**
 * @param {Project} project
 * @param {string} trainId
 * @param {string} departureTime
 * @returns {Project}
 */
export const updateTrainDeparture = (project, trainId, departureTime) => {
  parseTime(departureTime);
  return {
    ...project,
    trainGroups: project.trainGroups.map((train) => {
      if (train.id !== trainId) return train;
      const updated = train.timetable.map((row, index) => (
        index === 0 ? { ...row, arrival: departureTime } : row
      ));
      return { ...train, timetable: recalculateTrainTimetable(project.stations, train, updated) };
    }),
  };
};

/**
 * @param {Project} project
 * @param {string} trainId
 * @param {number} rowIndex
 * @param {TimetableRowPatch} patch
 * @returns {Project}
 */
export const updateTimetableRow = (project, trainId, rowIndex, patch) => {
  const hasDwell = 'dwell' in patch;
  const hasReserveTime = 'reserveTime' in patch;
  const hasStops = 'stops' in patch;
  const hasSectionStops = 'sectionStops' in patch;
  const dwellValue = patch.dwell;
  const reserveTimeValue = patch.reserveTime;
  const stopsValue = patch.stops;
  const sectionStopsValue = patch.sectionStops;

  return {
    ...project,
    trainGroups: project.trainGroups.map((train) => {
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
      return {
        ...train,
        timetable: needsRecalc
          ? recalculateTrainTimetable(project.stations, train, updated, rowIndex)
          : updated,
      };
    }),
  };
};