import { formatTime, parseTime } from './utils.js';
import {
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
} from './constants.js';

export const getTrainStations = (stations, direction) => (
  direction === -1 ? [...stations].reverse() : stations
);

const getRouteBounds = (stations, direction, originStationId, terminusStationId) => {
  const directedStations = getTrainStations(stations, direction);
  const originIndex = directedStations.findIndex((station) => station.id === originStationId);
  const terminusIndex = directedStations.findIndex((station) => station.id === terminusStationId);
  if (originIndex < 0 || terminusIndex <= originIndex) return null;
  return { directedStations, originIndex, terminusIndex };
};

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

export const estimateRunningTime = (calcStations, index) => {
  if (index === 0) return 0;
  const distance = Math.max(0, calcStations[index].distance - calcStations[index - 1].distance);
  const speed = calcStations[index - 1].speed;
  if (speed <= 0) throw new RangeError(`Invalid section speed at index ${index - 1}`);
  return Math.max(1, Math.ceil((distance / speed) * 60));
};

export const recalculateTimetable = (timetable, startIndex = 0) => (
  timetable.reduce((acc, row, index) => {
    const isFirst = index === 0;
    const isLast = index === timetable.length - 1;
    if (index < startIndex) return [...acc, row];

    const dwell = isFirst || isLast ? 0 : Math.max(0, Math.round(row.dwell));
    const run = isFirst ? 0 : Math.max(1, Math.round(row.run));
    const arrival = index === startIndex
      ? row.arrival
      : formatTime(parseTime(acc[index - 1].arrival) + acc[index - 1].dwell + run);

    return [...acc, { arrival, run, dwell, stop: row.stop }];
  }, [])
);

export const createEstimatedTimetable = (stations, direction, startTime) => {
  const calcStations = getCalculationStations(stations, direction);
  const initial = calcStations.map((_, index) => ({
    arrival: startTime,
    run: estimateRunningTime(calcStations, index),
    dwell: index === 0 || index === calcStations.length - 1 || !calcStations[index].stoppable ? 0 : 1,
    stop: calcStations[index].stoppable,
  }));
  return recalculateTimetable(initial, 0);
};

export const projectTimetableRows = (stations, train) => (
  getTrainRoute(stations, train).map((station, index) => {
    const row = train.timetable[index];
    const departure = formatTime(parseTime(row.arrival) + row.dwell);
    return { station, row, departure };
  })
);

const createRouteTimetable = (
  stations,
  train,
  nextRoute,
  startTime,
  oldRoute = train ? getTrainRoute(stations, train) : [],
) => {
  const oldRowsByStationId = new Map(
    oldRoute.map((station, index) => [station.id, train.timetable[index]]),
  );
  const oldIndicesByStationId = new Map(
    oldRoute.map((station, index) => [station.id, index]),
  );
  const fullRoute = getTrainStations(stations, train?.direction ?? 1);
  const fullIndicesByStationId = new Map(
    fullRoute.map((station, index) => [station.id, index]),
  );
  const calcStations = getCalculationStations(stations, train?.direction ?? 1);
  const existingIndexes = nextRoute
    .map((station, index) => (oldRowsByStationId.has(station.id) ? index : -1))
    .filter((index) => index >= 0);

  const rows = nextRoute.map((station, index) => {
    const previous = oldRowsByStationId.get(station.id);
    const previousIndex = oldIndicesByStationId.get(station.id);
    const wasBoundary = previousIndex === 0 || previousIndex === oldRoute.length - 1;
    const isBoundary = index === 0 || index === nextRoute.length - 1;
    const fullIndex = fullIndicesByStationId.get(station.id);
    const estimatedRun = index === 0
      ? 0
      : estimateRunningTime(calcStations, fullIndex);
    const defaultDwell = station.stoppable === false ? 0 : 1;

    return {
      arrival: previous?.arrival ?? '',
      run: index === 0
        ? 0
        : previous && previous.run > 0 && !wasBoundary
          ? previous.run
          : estimatedRun,
      dwell: isBoundary
        ? 0
        : previous && !wasBoundary
          ? previous.dwell
          : defaultDwell,
      stop: previous?.stop ?? station.stoppable !== false,
    };
  });

  if (existingIndexes.length === 0) {
    rows[0].arrival = startTime;
    return recalculateTimetable(rows, 0);
  }

  let index = 0;
  while (index < rows.length) {
    if (rows[index].arrival) {
      index += 1;
      continue;
    }

    const gapStart = index;
    while (index < rows.length && !rows[index].arrival) index += 1;
    if (gapStart > 0) {
      for (let gapIndex = gapStart; gapIndex < index; gapIndex += 1) {
        rows[gapIndex].arrival = formatTime(
          parseTime(rows[gapIndex - 1].arrival)
            + rows[gapIndex - 1].dwell
            + rows[gapIndex].run,
        );
      }
    } else {
      for (let gapIndex = index - 1; gapIndex >= gapStart; gapIndex -= 1) {
        rows[gapIndex].arrival = formatTime(
          parseTime(rows[gapIndex + 1].arrival)
            - rows[gapIndex].dwell
            - rows[gapIndex + 1].run,
        );
      }
    }
  }

  return rows;
};

export const calculateInfrastructureStats = (stations) => {
  const totalDistance = stations[stations.length - 1].distance;
  const sectionCount = stations.length - 1;
  const maxSpeed = Math.max(...stations.slice(0, -1).map((station) => station.speed));
  return { totalDistance, sectionCount, maxSpeed };
};

export const calculateTimetableSummary = (rows) => {
  const totalDwell = rows.slice(1, -1).reduce((sum, { row }) => sum + row.dwell, 0);
  const totalRun = rows.slice(1).reduce((sum, { row }) => sum + row.run, 0);
  return {
    departure: rows[0].departure,
    arrival: rows[rows.length - 1].row.arrival,
    journeyMinutes: totalRun + totalDwell,
    totalDwell,
  };
};

const insertAt = (list, index, item) => [
  ...list.slice(0, index),
  item,
  ...list.slice(index),
];

const removeAt = (list, index) => [
  ...list.slice(0, index),
  ...list.slice(index + 1),
];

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
    stoppable: true,
    sectionTracks: previousStation.sectionTracks ?? 2,
  };

  const nextStations = insertAt(project.stations, terminalIndex, newStation);

  const nextTrains = project.trainGroups.map((train) => {
    const oldRoute = getTrainRoute(project.stations, train);
    const nextRoute = getTrainRoute(nextStations, train);
    return {
      ...train,
      timetable: createRouteTimetable(
        nextStations,
        train,
        nextRoute,
        train.timetable[0].arrival,
        oldRoute,
      ),
    };
  });

  return { ...project, stations: nextStations, trainGroups: nextTrains };
};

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

    let nextRouteBounds = getRouteBounds(
      nextStations,
      train.direction,
      originStationId,
      terminusStationId,
    );
    if (!nextRouteBounds) {
      originStationId = directedStations[0].id;
      terminusStationId = directedStations[directedStations.length - 1].id;
      nextRouteBounds = getRouteBounds(
        nextStations,
        train.direction,
        originStationId,
        terminusStationId,
      );
    }
    const nextRoute = nextRouteBounds.directedStations.slice(
      nextRouteBounds.originIndex,
      nextRouteBounds.terminusIndex + 1,
    );
    return {
      ...train,
      originStationId,
      terminusStationId,
      timetable: createRouteTimetable(
        nextStations,
        train,
        nextRoute,
        train.timetable[0].arrival,
        oldRoute,
      ),
    };
  });

  return { ...project, stations: nextStations, trainGroups: nextTrains };
};

export const updateStation = (project, stationId, patch) => {
  const targetIndex = project.stations.findIndex((station) => station.id === stationId);
  if (targetIndex < 0) return project;

  const current = project.stations[targetIndex];
  const isFirst = targetIndex === 0;
  const isLast = targetIndex === project.stations.length - 1;

  if ('name' in patch && (typeof patch.name !== 'string' || patch.name.trim().length === 0)) {
    return project;
  }
  if ('tracks' in patch && (!Number.isInteger(patch.tracks) || patch.tracks < 1 || patch.tracks > 4)) {
    return project;
  }
  if ('stoppable' in patch && typeof patch.stoppable !== 'boolean') {
    return project;
  }
  if ('sectionTracks' in patch && (!Number.isInteger(patch.sectionTracks) || patch.sectionTracks < 1 || patch.sectionTracks > 4)) {
    return project;
  }
  if ('speed' in patch && (isLast || !Number.isFinite(patch.speed) || patch.speed < 1)) {
    return project;
  }
  if ('distance' in patch && (isFirst || !Number.isFinite(patch.distance) || patch.distance < 0)) {
    return project;
  }

  const updatedStations = project.stations.map((station) => (
    station.id !== stationId
      ? station
      : {
        ...station,
        ...('name' in patch ? { name: patch.name.trim() } : {}),
        ...('tracks' in patch ? { tracks: patch.tracks } : {}),
        ...('stoppable' in patch ? { stoppable: patch.stoppable } : {}),
        ...('sectionTracks' in patch ? { sectionTracks: patch.sectionTracks } : {}),
        ...('speed' in patch ? { speed: Math.round(patch.speed) } : {}),
        ...('distance' in patch ? { distance: Number(patch.distance.toFixed(1)) } : {}),
      }
  ));

  if (!('distance' in patch)) {
    const updatedProject = { ...project, stations: updatedStations };
    if (!('stoppable' in patch) || patch.stoppable || current.stoppable === false) {
      return updatedProject;
    }

    const trains = project.trainGroups.map((train) => {
      const route = getTrainRoute(updatedStations, train);
      const rowIndex = route.findIndex((station) => station.id === stationId);
      if (rowIndex < 0) return train;
      const timetable = train.timetable.map((row, index) => (
        index === rowIndex ? { ...row, dwell: 0, stop: false } : row
      ));
      return {
        ...train,
        timetable: recalculateTimetable(timetable, rowIndex),
      };
    });
    return { ...updatedProject, trainGroups: trains };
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

  const nextTrains = project.trainGroups.map((train) => {
    const oldRoute = getTrainRoute(project.stations, train);
    const nextRoute = getTrainRoute(nextStations, train);
    return {
      ...train,
      timetable: createRouteTimetable(
        nextStations,
        train,
        nextRoute,
        train.timetable[0].arrival,
        oldRoute,
      ),
    };
  });

  return { ...project, stations: nextStations, trainGroups: nextTrains };
};

export const addTrainGroup = (project, {
  id,
  name,
  startTime,
  serviceCount,
  intervalMinutes,
}) => {
  if (typeof name !== 'string' || !name.trim()) throw new TypeError('Train group name is required');
  if (!Number.isInteger(serviceCount) || serviceCount < 1 || serviceCount > MAX_GROUP_SERVICES) {
    throw new RangeError(`Train group service count must be between 1 and ${MAX_GROUP_SERVICES}`);
  }
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1
    || intervalMinutes > MAX_GROUP_INTERVAL_MINUTES) {
    throw new RangeError(`Train group interval must be between 1 and ${MAX_GROUP_INTERVAL_MINUTES} minutes`);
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
        timetable: createEstimatedTimetable(project.stations, 1, startTime),
      },
    ],
  };
};

export const updateTrainRoute = (project, trainId, originStationId, terminusStationId) => {
  const train = project.trainGroups.find((item) => item.id === trainId);
  if (!train) return project;

  const bounds = getRouteBounds(
    project.stations,
    train.direction,
    originStationId,
    terminusStationId,
  );
  if (!bounds) return project;

  const nextRoute = bounds.directedStations.slice(bounds.originIndex, bounds.terminusIndex + 1);
  const nextTrain = {
    ...train,
    originStationId,
    terminusStationId,
    timetable: createRouteTimetable(
      project.stations,
      train,
      nextRoute,
      train.timetable[0].arrival,
    ),
  };
  return {
    ...project,
    trainGroups: project.trainGroups.map((item) => (item.id === trainId ? nextTrain : item)),
  };
};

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

export const updateTrainGroup = (project, trainId, patch) => {
  if ('name' in patch && (typeof patch.name !== 'string' || !patch.name.trim())) return project;
  if ('serviceCount' in patch
    && (!Number.isInteger(patch.serviceCount) || patch.serviceCount < 1
      || patch.serviceCount > MAX_GROUP_SERVICES)) return project;
  if ('intervalMinutes' in patch
    && (!Number.isInteger(patch.intervalMinutes) || patch.intervalMinutes < 1
      || patch.intervalMinutes > MAX_GROUP_INTERVAL_MINUTES)) return project;

  return {
    ...project,
    trainGroups: project.trainGroups.map((group) => (
      group.id !== trainId
        ? group
        : { ...group, ...patch, ...('name' in patch ? { name: patch.name.trim() } : {}) }
    )),
  };
};

export const deleteTrainGroup = (project, trainId) => ({
  ...project,
  trainGroups: project.trainGroups.filter((train) => train.id !== trainId),
});

export const reverseTrain = (project, trainId) => ({
  ...project,
  trainGroups: project.trainGroups.map((train) => {
    if (train.id !== trainId) return train;
    const nextDirection = train.direction === 1 ? -1 : 1;
    const count = train.timetable.length;
    const startArrival = train.timetable[count - 1].arrival;

    const reversedRows = train.timetable
      .slice()
      .reverse()
      .map((row, index) => ({
        arrival: index === 0 ? startArrival : row.arrival,
        run: index === 0 ? 0 : train.timetable[count - index].run,
        dwell: index === 0 || index === count - 1 ? 0 : row.dwell,
        stop: row.stop,
      }));

    return {
      ...train,
      direction: nextDirection,
      originStationId: train.terminusStationId,
      terminusStationId: train.originStationId,
      timetable: recalculateTimetable(reversedRows, 0),
    };
  }),
});

export const updateTrainDeparture = (project, trainId, departureTime) => {
  parseTime(departureTime);
  return {
    ...project,
    trainGroups: project.trainGroups.map((train) => {
      if (train.id !== trainId) return train;
      const updated = train.timetable.map((row, index) => (
        index === 0 ? { ...row, arrival: departureTime } : row
      ));
      return { ...train, timetable: recalculateTimetable(updated, 0) };
    }),
  };
};

export const updateTimetableRow = (project, trainId, rowIndex, patch) => ({
  ...project,
  trainGroups: project.trainGroups.map((train) => {
    if (train.id !== trainId) return train;
    if (rowIndex < 0 || rowIndex >= train.timetable.length) return train;

    const isFirst = rowIndex === 0;
    const isLast = rowIndex === train.timetable.length - 1;
    const station = getTrainRoute(project.stations, train)[rowIndex];

    if ('dwell' in patch && (isFirst || isLast || !Number.isInteger(patch.dwell) || patch.dwell < 0)) {
      return train;
    }
    if (station.stoppable === false && 'dwell' in patch && patch.dwell !== 0) {
      return train;
    }
    if ('run' in patch && (isFirst || !Number.isInteger(patch.run) || patch.run < 1)) {
      return train;
    }
    if ('stop' in patch && typeof patch.stop !== 'boolean') {
      return train;
    }
    if (station.stoppable === false && patch.stop === true) {
      return train;
    }

    const updated = train.timetable.map((row, index) => {
      if (index !== rowIndex) return row;
      if ('run' in patch) {
        const prev = train.timetable[index - 1];
        const arrival = formatTime(parseTime(prev.arrival) + prev.dwell + patch.run);
        return { ...row, run: patch.run, arrival };
      }
      return { ...row, ...patch };
    });

    const needsRecalc = 'run' in patch || 'dwell' in patch;
    return {
      ...train,
      timetable: needsRecalc ? recalculateTimetable(updated, rowIndex) : updated,
    };
  }),
});