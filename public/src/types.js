/** Shared JSDoc types for the RailGraph client and server. */

/**
 * @typedef {object} Station
 * @property {string} id
 * @property {string} name
 * @property {number} tracks Track count.
 * @property {string[]} lines Line numbers serving this station.
 */

/**
 * A physical track segment between two stations. Sections are bidirectional
 * and can be referenced by any train route.
 * @typedef {object} Section
 * @property {string} id
 * @property {string} fromStationId
 * @property {string} toStationId
 * @property {number} distanceKm
 * @property {number} speedKmh
 * @property {number} tracks Track count for this section.
 * @property {string[]} lines Line numbers shared by both endpoint stations.
 */

/**
 * One traversal of a section in a path.
 * @typedef {object} PathLeg
 * @property {string} sectionId
 * @property {string} fromStationId
 * @property {string} toStationId
 */

/**
 * @typedef {object} TimetableRow
 * @property {string} arrival HH:MM arrival time.
 * @property {number} reserveTime Extra minutes added to the calculated run.
 * @property {number} dwell Minutes spent at the station.
 * @property {boolean} stops Whether the service stops at the station.
 * @property {number} sectionStops Additional intermediate stops in the arriving section.
 */

/**
 * @typedef {object} TrainGroup
 * @property {string} id
 * @property {string} name
 * @property {PathLeg[]} route Ordered sections travelled by the service.
 * @property {number} serviceCount
 * @property {number} intervalMinutes
 * @property {number} acceleration Metres per second squared.
 * @property {number} deceleration Metres per second squared.
 * @property {TimetableRow[]} timetable One row per station on the group's route.
 */

/**
 * @typedef {object} Network
 * @property {string} name
 * @property {Station[]} stations
 * @property {Section[]} sections
 * @property {TrainGroup[]} trainGroups
 */

/**
 * @typedef {TrainGroup & { groupId: string, serviceStartMinute: number }} ExpandedTrainService
 */

/**
 * @typedef {object} TimetableProjectionRow
 * @property {Station} station
 * @property {TimetableRow} row
 * @property {number} allocatedRun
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

/**
 * @typedef {object} RouteGeometry
 * @property {Station[]} stations
 * @property {Section[]} sections
 * @property {number[]} stationDistances
 * @property {number} totalDistance
 * @property {number} sectionCount
 * @property {number} maxSpeed
 */

/**
 * @typedef {TimetableProjectionRow & {
 *   arrivalMinute: number,
 *   departureMinute: number,
 *   routeDistanceKm: number,
 * }} RouteTimelinePoint
 */

/**
 * @typedef {object} RouteServiceSegment
 * @property {RouteTimelinePoint[]} points
 * @property {boolean} continuesBefore
 * @property {boolean} continuesAfter
 */

/**
 * @typedef {object} RouteContinuation
 * @property {PathLeg[]} legs Section added before or after the current route.
 * @property {string} startStationId First station of the continuation.
 * @property {string} endStationId Last station of the continuation.
 */

/**
 * @typedef {object} RouteContinuations
 * @property {RouteContinuation[]} before Ways to extend the route at its origin.
 * @property {RouteContinuation[]} after Ways to extend the route at its terminus.
 */

/** @typedef {Partial<Pick<Station, 'name' | 'tracks' | 'lines'>>} StationPatch */
/** @typedef {Partial<Pick<Section, 'distanceKm' | 'speedKmh' | 'tracks'>>} SectionPatch */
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
 * @typedef {object} Toast
 * @property {number} id
 * @property {string} message
 */

/**
 * @typedef {object} StationDialogDraft
 * @property {string} name
 * @property {number} tracks
 * @property {string[]} lines
 */

/**
 * @typedef {object} NetworkSummary
 * @property {string} slug
 * @property {string} name
 * @property {number} stationCount
 * @property {number} sectionCount
 * @property {number} trainGroupCount
 */

/**
 * Shared prompt/confirm modal state used on the home and workspace pages.
 * @typedef {object} AppDialog
 * @property {'prompt' | 'confirm'} kind
 * @property {string} action
 * @property {string} title
 * @property {string} [message]
 * @property {string} [label]
 * @property {string} [value]
 * @property {string} [placeholder]
 * @property {string} [emptyError]
 * @property {string} [confirmLabel]
 * @property {boolean} [danger]
 * @property {string} [error]
 * @property {string} [targetId]
 */

/**
 * @typedef {object} ErrorState
 * @property {'error'} page
 * @property {string} error
 */

/**
 * @typedef {object} HomeState
 * @property {'home'} page
 * @property {boolean} loading
 * @property {boolean} pending
 * @property {NetworkSummary[]} networks
 * @property {string} error
 * @property {AppDialog | null} dialog
 */

/**
 * @typedef {'current' | 'single-label' | 'transfer-columns' | 'owning-edges' | 'canonical-node' | 'topology' | 'line-filter' | 'duplicate-audit'} MapMode
 */

/**
 * @typedef {object} WorkspaceState
 * @property {'workspace'} page
 * @property {string} networkSlug
 * @property {'infrastructure' | 'timetable' | 'graph' | 'map'} view
 * @property {Network | null} network
 * @property {string | null} selectedTrainGroupId
 * @property {MapMode} mapMode
 * @property {string} mapFocusLine
 * @property {boolean} loading
 * @property {string} saveStatus
 * @property {boolean} saveError
 * @property {Toast | null} toast
 * @property {AppDialog | null} dialog
 * @property {boolean} groupDialogOpen
 * @property {string} groupDialogError
 * @property {PathLeg[] | null} groupDialogRoute
 * @property {string} groupDialogOriginStationId
 * @property {string} groupDialogTerminusStationId
 * @property {string | null} trainRouteDraftGroupId
 * @property {PathLeg[]} trainRouteDraftRoute
 * @property {string} trainRouteDraftOriginStationId
 * @property {string} trainRouteDraftTerminusStationId
 * @property {boolean} stationDialogOpen
 * @property {'station' | 'connect'} stationDialogStep
 * @property {string} stationDialogError
 * @property {StationDialogDraft | null} stationDialogDraft
 * @property {boolean} sectionDialogOpen
 * @property {string} sectionDialogError
 */

/** @typedef {WorkspaceState | HomeState | ErrorState} AppState */

/** @typedef {WorkspaceState & { network: Network }} WorkspaceViewState */

export {};
