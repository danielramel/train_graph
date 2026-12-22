/** Shared JSDoc types for the RailGraph client and server. */

/**
 * @typedef {object} Station
 * @property {string} id
 * @property {string} name
 * @property {number} distance Kilometres from the line origin.
 * @property {number} speed Section speed limit in km/h; 0 on the final station.
 * @property {number} tracks Platform count.
 * @property {number} sectionTracks Track count for the section after this station.
 */

/**
 * @typedef {object} TimetableRow
 * @property {string} arrival HH:MM arrival time.
 * @property {number} reserveTime Extra minutes added to the calculated run.
 * @property {number} [extraRun] Legacy alias for reserveTime.
 * @property {number} [run] Legacy running-time field.
 * @property {number} dwell Minutes spent at the station.
 * @property {boolean} stops Whether the service stops at the station.
 * @property {number} sectionStops Additional intermediate stops in the section.
 */

/**
 * @typedef {object} TrainGroup
 * @property {string} id
 * @property {string} name
 * @property {1 | -1} direction
 * @property {string} originStationId
 * @property {string} terminusStationId
 * @property {number} serviceCount
 * @property {number} intervalMinutes
 * @property {number} acceleration Metres per second squared.
 * @property {number} deceleration Metres per second squared.
 * @property {TimetableRow[]} timetable One row per station on the group's route.
 */

/**
 * @typedef {object} Project
 * @property {string} name
 * @property {Station[]} stations
 * @property {TrainGroup[]} trainGroups
 */

/**
 * @typedef {TrainGroup & { groupId: string, serviceStartMinute: number }} ExpandedTrainService
 */

/**
 * @typedef {object} TimetableProjectionRow
 * @property {Station} station
 * @property {TimetableRow} row
 * @property {number} calculatedRun
 * @property {number} calculatedRunSeconds
 * @property {number} run
 * @property {string} departure
 */

/**
 * @typedef {object} TimetableSummary
 * @property {string} departure
 * @property {string} arrival
 * @property {number} journeyMinutes
 * @property {number} totalDwell
 */

/**
 * @typedef {object} InfrastructureStats
 * @property {number} totalDistance
 * @property {number} sectionCount
 * @property {number} maxSpeed
 */

/** @typedef {Partial<Pick<Station, 'name' | 'distance' | 'speed' | 'tracks' | 'sectionTracks'>>} StationPatch */
/** @typedef {Partial<Pick<TrainGroup, 'name' | 'serviceCount' | 'intervalMinutes' | 'acceleration' | 'deceleration'>>} TrainGroupPatch */
/** @typedef {Partial<Pick<TimetableRow, 'reserveTime' | 'dwell' | 'stops' | 'sectionStops'>>} TimetableRowPatch */

/**
 * @typedef {object} RunningTimeDetails
 * @property {number} minutes
 * @property {number} seconds
 */

/**
 * @typedef {object} RunningTimeOptions
 * @property {boolean} [movingStart]
 * @property {boolean} [movingEnd]
 * @property {number} [stops]
 */

/**
 * @typedef {object} GraphResult
 * @property {number} width
 * @property {number} height
 * @property {string} viewBox
 * @property {string} markup
 */

/**
 * @typedef {object} LineSummary
 * @property {string} id
 * @property {Project} project
 */

/**
 * @typedef {object} Toast
 * @property {number} id
 * @property {string} message
 */

/**
 * @typedef {object} PickerState
 * @property {'picker'} page
 * @property {LineSummary[]} lines
 * @property {boolean} loading
 * @property {boolean} groupDialogOpen
 * @property {string} groupDialogError
 * @property {Toast | null} toast
 */

/**
 * @typedef {object} ErrorState
 * @property {'error'} page
 * @property {string} error
 */

/**
 * @typedef {object} WorkspaceState
 * @property {'workspace'} page
 * @property {string} lineId
 * @property {'infrastructure' | 'timetable' | 'graph'} view
 * @property {Project | null} project
 * @property {string | null} selectedTrainGroupId
 * @property {boolean} loading
 * @property {string} saveStatus
 * @property {boolean} saveError
 * @property {Toast | null} toast
 * @property {boolean} groupDialogOpen
 * @property {string} groupDialogError
 */

/** @typedef {PickerState | ErrorState | WorkspaceState} AppState */

/** @typedef {WorkspaceState & { project: Project }} WorkspaceViewState */

export {};
