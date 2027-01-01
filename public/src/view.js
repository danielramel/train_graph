import {
  durationLabel,
  escapeHtml,
  formatNumber,
  formatSeconds,
  formatTime,
  parseTime,
} from './utils.js';
import {
  calculateInfrastructureStats,
  calculateTimetableSummary,
  getPathGeometry,
  getRouteGeometry,
  getRouteNextChoices,
  getTrainRouteStations,
  projectTimetableRows,
} from './domain.js';
import { MAP_MODES, getNetworkLines, orderLineStations } from './networkMap.js';
import {
  DEFAULT_ACCELERATION,
  DEFAULT_DECELERATION,
  DEFAULT_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
  MAX_TRACKS,
  MIN_ACCELERATION,
  MIN_DECELERATION,
  MIN_TRACKS,
} from './constants.js';

/** @typedef {import('./types.js').AppState} AppState */
/** @typedef {import('./types.js').HomeState} HomeState */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').PathLeg} PathLeg */
/** @typedef {import('./types.js').Station} Station */
/** @typedef {import('./types.js').WorkspaceState} WorkspaceState */
/** @typedef {import('./types.js').WorkspaceViewState} WorkspaceViewState */

const WORKSPACE_VIEWS = Object.freeze([
  {
    id: 'infrastructure',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3v18M19 3v18M5 7h14M5 12h14M5 17h14"/><path d="m8 3-2 18M16 3l2 18"/></svg>',
    label: 'Infrastructure',
  },
  { id: 'timetable', icon: '◷', label: 'Timetable' },
  {
    id: 'graph',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3v17h16M7 16l4-5 3 2 5-7"/><circle cx="7" cy="16" r="1.25"/><circle cx="11" cy="11" r="1.25"/><circle cx="14" cy="13" r="1.25"/><circle cx="19" cy="6" r="1.25"/></svg>',
    label: 'Train graph',
  },
  {
    id: 'map',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="18" r="2"/><circle cx="12" cy="6" r="2"/><circle cx="19" cy="15" r="2"/><path d="M7 17l3-9M13.8 7.2l3.4 5.8M7 18h12"/></svg>',
    label: 'Network map',
  },
]);

export const DEFAULT_GROUP_DEPARTURE = '06:40';
export const DEFAULT_GROUP_INTERVAL = DEFAULT_GROUP_INTERVAL_MINUTES;
const DEFAULT_SECTION_DISTANCE_KM = 1;
const DEFAULT_SECTION_SPEED_KMH = 100;
const DEFAULT_SECTION_TRACKS = 2;
const DEFAULT_STATION_TRACKS = 2;

/** @param {string} message @returns {string} */
const renderErrorView = (message) => `
  <main class="error-view">
    <div class="brand">
      <div class="brand-mark"><span></span><span></span><span></span></div>
      <div><strong>RailGraph</strong><small>TRAIN GRAPH CREATOR</small></div>
    </div>
    <div class="eyebrow"><span class="eyebrow-line"></span> ERROR</div>
    <h1>Unable to load view</h1>
    <p>${escapeHtml(message)}</p>
    <a class="button button-primary" href="/" data-nav>Back to networks</a>
  </main>
`;

/**
 * @param {string} field
 * @param {boolean} selected
 * @returns {string}
 */
const selectedAttr = (field, selected) => (selected ? 'selected' : '');

/**
 * @param {string[]} lines
 * @returns {string}
 */
const renderLineBadges = (lines) => (
  lines.length > 0
    ? `<span class="line-badge-list">${lines.map((line) => `<span class="line-badge">${escapeHtml(line)}</span>`).join('')}</span>`
    : '<span class="line-empty">—</span>'
);

/**
 * @param {Network} network
 * @returns {string[]}
 */
const getExistingLineNumbers = (network) => (
  [...new Set(network.stations.flatMap((station) => station.lines ?? []))]
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
);

/**
 * @param {string[]} existingLines
 * @param {string[]} assignedLines
 * @returns {string}
 */
const renderLinePickerOptions = (existingLines, assignedLines) => {
  const assigned = new Set(assignedLines);
  const available = existingLines.filter((line) => !assigned.has(line));
  return [
    '<option value="">＋ Add line…</option>',
    ...available.map((line) => (
      `<option value="${escapeHtml(line)}">Line ${escapeHtml(line)}</option>`
    )),
    '<option value="__new__">＋ New line…</option>',
  ].join('');
};

/**
 * @param {string[]} lines
 * @param {string} removeAction
 * @returns {string}
 */
const renderRemovableLineBadges = (lines, removeAction) => (
  lines.length > 0
    ? lines.map((line) => `
      <span class="line-chip">
        <span class="line-badge">${escapeHtml(line)}</span>
        <button
          type="button"
          class="line-chip-remove"
          data-action="${removeAction}"
          data-line="${escapeHtml(line)}"
          aria-label="Remove line ${escapeHtml(line)}"
        >×</button>
      </span>
    `).join('')
    : '<span class="line-empty">No lines</span>'
);

/**
 * @param {string} line
 * @returns {string}
 */
const renderLineGroupDeleteButton = (line) => (
  line
    ? `
      <button
        type="button"
        class="delete-button line-group-delete"
        data-action="delete-line"
        data-line="${escapeHtml(line)}"
        aria-label="Delete line ${escapeHtml(line)}"
        title="Delete line ${escapeHtml(line)}"
      >×</button>
    `
    : ''
);

/**
 * @param {Network} network
 * @param {Station} station
 * @param {number} trackCount
 * @param {string[]} existingLines
 * @returns {string}
 */
const renderStationRow = (network, station, trackCount, existingLines) => {
  const stationById = new Map(network.stations.map((item) => [item.id, item]));
  const stationLines = station.lines ?? [];
  const connectedNames = network.sections
    .flatMap((section) => {
      if (section.fromStationId === station.id) return [section.toStationId];
      if (section.toStationId === station.id) return [section.fromStationId];
      return [];
    })
    .map((stationId) => stationById.get(stationId)?.name ?? stationId);
  const connectionLabel = connectedNames.length > 0
    ? [...new Set(connectedNames)].join(' · ')
    : 'Not connected';
  return `
    <div class="station-row station-table-grid" data-station-id="${escapeHtml(station.id)}">
      <div class="station-name-cell">
        <input
          class="station-name-input"
          data-station-field="name"
          value="${escapeHtml(station.name)}"
          aria-label="${escapeHtml(station.name)} name"
        />
      </div>
      <div class="station-lines-cell">
        <div class="line-picker">
          <div class="line-chip-list">
            ${renderRemovableLineBadges(stationLines, 'remove-station-line')}
          </div>
          <select
            class="line-picker-select"
            data-line-picker-station="${escapeHtml(station.id)}"
            aria-label="Add line number to ${escapeHtml(station.name)}"
          >
            ${renderLinePickerOptions(existingLines, stationLines)}
          </select>
        </div>
      </div>
      <div class="field-with-unit">
        <input
          class="inline-input tracks-input"
          data-station-field="tracks"
          type="number"
          min="${MIN_TRACKS}"
          max="${MAX_TRACKS}"
          step="1"
          value="${station.tracks}"
          aria-label="${escapeHtml(station.name)} track count"
        />
        <span class="field-unit">TRACKS</span>
      </div>
      <span class="station-connections" title="${escapeHtml(connectionLabel)}">${escapeHtml(connectionLabel)}</span>
      <button
        class="delete-button"
        data-action="delete-station"
        aria-label="Delete ${escapeHtml(station.name)}"
        ${trackCount <= 1 ? 'disabled' : ''}
      >×</button>
    </div>
  `;
};

/**
 * @param {Network} network
 * @param {import('./types.js').Section} section
 * @returns {string}
 */
const renderSectionRow = (network, section) => {
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  const fromName = stationById.get(section.fromStationId)?.name ?? section.fromStationId;
  const toName = stationById.get(section.toStationId)?.name ?? section.toStationId;
  const label = `${fromName} — ${toName}`;
  const sectionLines = section.lines ?? [];
  return `
    <div class="section-row section-table-grid" data-section-id="${escapeHtml(section.id)}">
      <span class="section-name">${escapeHtml(fromName)} ↔ ${escapeHtml(toName)}</span>
      <span class="section-lines">${renderLineBadges(sectionLines)}</span>
      <span class="section-metric">
        <input
          class="inline-input"
          data-section-field="distanceKm"
          type="number"
          min="0.1"
          step="0.1"
          value="${section.distanceKm}"
          aria-label="${escapeHtml(label)} length in kilometres"
        />
        <span class="field-unit">KM</span>
      </span>
      <span class="section-metric">
        <input
          class="inline-input tracks-input"
          data-section-field="tracks"
          type="number"
          min="${MIN_TRACKS}"
          max="${MAX_TRACKS}"
          step="1"
          value="${section.tracks}"
          aria-label="${escapeHtml(label)} track count"
        />
      </span>
      <span class="section-metric">
        <input
          class="inline-input speed-input"
          data-section-field="speedKmh"
          type="number"
          min="1"
          step="5"
          value="${section.speedKmh}"
          aria-label="${escapeHtml(label)} speed"
        />
        <span class="field-unit">KM/H</span>
      </span>
      <button
        class="delete-button"
        data-action="delete-section"
        aria-label="Delete section ${escapeHtml(label)}"
      >×</button>
    </div>
  `;
};

/**
 * Order one line's stations and sections by walking from one terminal end to
 * the other along its connections. Disconnected pieces are walked in turn and
 * isolated stations go last. Sections follow the station traversal order.
 * @param {Station[]} stations
 * @param {import('./types.js').Section[]} sections
 * @returns {{ stations: Station[], sections: import('./types.js').Section[] }}
 */
const sortLineInfrastructure = (stations, sections) => {
  const stationIds = new Set(stations.map((station) => station.id));
  const lineSections = sections.filter((section) => (
    stationIds.has(section.fromStationId) && stationIds.has(section.toStationId)
  ));
  const connectedIds = new Set();
  for (const section of lineSections) {
    connectedIds.add(section.fromStationId);
    connectedIds.add(section.toStationId);
  }
  const connectedStations = stations.filter((station) => connectedIds.has(station.id));
  const isolatedStations = stations
    .filter((station) => !connectedIds.has(station.id))
    .sort((left, right) => left.name.localeCompare(right.name));
  const orderedStations = [
    ...orderLineStations(connectedStations, lineSections),
    ...isolatedStations,
  ];
  const stationRank = new Map(orderedStations.map((station, index) => [station.id, index]));
  const orderedSections = [...sections].sort((left, right) => {
    const leftRanks = [left.fromStationId, left.toStationId]
      .map((id) => stationRank.get(id) ?? Infinity)
      .sort((a, b) => a - b);
    const rightRanks = [right.fromStationId, right.toStationId]
      .map((id) => stationRank.get(id) ?? Infinity)
      .sort((a, b) => a - b);
    return ((leftRanks[0] ?? Infinity) - (rightRanks[0] ?? Infinity))
      || ((leftRanks[1] ?? Infinity) - (rightRanks[1] ?? Infinity))
      || left.id.localeCompare(right.id);
  });
  return { stations: orderedStations, sections: orderedSections };
};

/**
 * @param {Network} network
 * @returns {string}
 */
const renderInfrastructurePanel = (network) => {
  const stats = calculateInfrastructureStats(network);
  const existingLines = getExistingLineNumbers(network);
  /** @type {Map<string, Station[]>} */
  const stationsByLine = new Map();
  for (const station of network.stations) {
    const stationLines = station.lines ?? [];
    const groupKeys = stationLines.length > 0 ? stationLines : [''];
    for (const line of groupKeys) {
      const members = stationsByLine.get(line) ?? [];
      members.push(station);
      stationsByLine.set(line, members);
    }
  }
  const groupLines = [...stationsByLine.keys()].sort((left, right) => {
    if (left === '') return 1;
    if (right === '') return -1;
    return left.localeCompare(right, undefined, { numeric: true });
  });
  /** @param {string[]} lines @returns {string[]} */
  const getGroupKeys = (lines) => (lines.length > 0 ? lines : ['']);
  const stationGroups = groupLines.map((line) => {
    const members = stationsByLine.get(line) ?? [];
    const lineSections = network.sections.filter((section) => (
      getGroupKeys(section.lines ?? []).includes(line)
    ));
    const orderedStations = sortLineInfrastructure(members, lineSections).stations;
    const rows = orderedStations.map((station) => (
      renderStationRow(network, station, network.stations.length, existingLines)
    )).join('');
    const heading = line
      ? `<span class="line-badge line-badge-large">${escapeHtml(line)}</span><span class="line-group-title">LINE</span>`
      : '<span class="line-group-title">NO LINE</span>';
    return `
      <div class="station-line-group" data-line-group="${line ? escapeHtml(line) : '__unassigned'}">
        <div class="line-group-header">
          <span class="line-group-label">${heading}</span>
          <span class="line-group-meta">
            <span class="line-group-count">${members.length} STATION${members.length === 1 ? '' : 'S'}</span>
            ${renderLineGroupDeleteButton(line)}
          </span>
        </div>
        ${rows}
      </div>
    `;
  }).join('');
  /** @type {Map<string, import('./types.js').Section[]>} */
  const sectionsByLine = new Map();
  for (const section of network.sections) {
    const sectionLines = section.lines ?? [];
    const groupKeys = sectionLines.length > 0 ? sectionLines : [''];
    for (const line of groupKeys) {
      const members = sectionsByLine.get(line) ?? [];
      members.push(section);
      sectionsByLine.set(line, members);
    }
  }
  const sectionGroupLines = [...sectionsByLine.keys()].sort((left, right) => {
    if (left === '') return 1;
    if (right === '') return -1;
    return left.localeCompare(right, undefined, { numeric: true });
  });
  const sectionGroups = sectionGroupLines.map((line) => {
    const members = sectionsByLine.get(line) ?? [];
    const lineStations = stationsByLine.get(line) ?? [];
    const orderedSections = sortLineInfrastructure(lineStations, members).sections;
    const rows = orderedSections.map((section) => renderSectionRow(network, section)).join('');
    const heading = line
      ? `<span class="line-badge line-badge-large">${escapeHtml(line)}</span><span class="line-group-title">LINE</span>`
      : '<span class="line-group-title">NO LINE</span>';
    return `
      <div class="section-line-group" data-line-group="${line ? escapeHtml(line) : '__unassigned'}">
        <div class="line-group-header">
          <span class="line-group-label">${heading}</span>
          <span class="line-group-meta">
            <span class="line-group-count">${members.length} SECTION${members.length === 1 ? '' : 'S'}</span>
            ${renderLineGroupDeleteButton(line)}
          </span>
        </div>
        ${rows}
      </div>
    `;
  }).join('');

  return `
    <section class="view-panel">
      <div class="section-intro">
        <div>
          <div class="eyebrow"><span class="eyebrow-line"></span> NETWORK</div>
          <h2>Network infrastructure</h2>
          <p>Add stations, then connect them with sections.</p>
        </div>
        <div class="section-actions">
          <button
            class="button button-secondary"
            data-action="open-section-dialog"
            ${network.stations.length < 2 ? 'disabled' : ''}
          ><span>⇄</span> Add section</button>
          <button class="button button-primary" data-action="add-station"><span>＋</span> Add station</button>
        </div>
      </div>
      <div class="stats-row">
        <div class="stat-card">
          <span class="stat-label">STATIONS</span>
          <span class="stat-value">${network.stations.length}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">TOTAL DISTANCE</span>
          <span class="stat-value">${formatNumber(stats.totalDistance)} <small class="field-unit">KM</small></span>
        </div>
        <div class="stat-card">
          <span class="stat-label">SECTIONS</span>
          <span class="stat-value">${stats.sectionCount}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">HIGHEST SPEED</span>
          <span class="stat-value stat-accent">${stats.maxSpeed} <small class="field-unit">KM/H</small></span>
        </div>
      </div>
      <div class="infrastructure-stack">
        <div class="table-card infrastructure-card">
          <div class="table-header station-table-grid">
            <span>STATION</span><span>LINES</span><span>TRACKS</span><span>CONNECTED TO</span><span></span>
          </div>
          <div>${stationGroups || '<div class="table-empty">No stations yet.</div>'}</div>
        </div>
        <div class="table-card infrastructure-card">
          <div class="table-header section-table-grid">
            <span>SECTION</span><span>LINES</span><span>LENGTH</span><span>TRACKS</span><span>SPEED</span><span></span>
          </div>
          <div>${sectionGroups || '<div class="table-empty">No sections yet. Add a station and connect it to an existing station.</div>'}</div>
        </div>
      </div>
    </section>
  `;
};

/**
 * @param {Network} network
 * @param {WorkspaceViewState} state
 * @returns {string}
 */
const renderStationDialog = (network, state) => {
  const { stationDialogStep: step, stationDialogDraft: draft, stationDialogError: error } = state;

  if (step === 'connect') {
    if (!draft) return '';
    const stationOptions = [...network.stations]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((station) => `
        <option value="${escapeHtml(station.id)}">${escapeHtml(station.name)}</option>
      `).join('');
    return `
      <div class="group-dialog-backdrop">
        <section class="group-dialog" role="dialog" aria-modal="true" aria-labelledby="connect-station-title">
          <div class="group-dialog-header">
            <div>
              <div class="eyebrow"><span class="eyebrow-line"></span> STEP 2 OF 2</div>
              <h2 id="connect-station-title">Connect ${escapeHtml(draft.name)}</h2>
            </div>
            <button class="group-dialog-close" type="button" data-action="close-station-dialog" aria-label="Close dialog">×</button>
          </div>
          <form data-form="station-connect">
            <div class="station-draft-summary">
              <span class="summary-label">NEW STATION</span>
              <strong>${escapeHtml(draft.name)}</strong>
              <span class="summary-label">${draft.tracks} TRACKS</span>
              ${draft.lines && draft.lines.length > 0
                ? `<span class="summary-label">LINES ${escapeHtml(draft.lines.join(', '))}</span>`
                : ''}
            </div>
            ${network.stations.length === 0
              ? '<div class="empty-state">Add an existing station before connecting a new one.</div>'
              : `
                <label class="group-dialog-field">
                  <span>CONNECT TO EXISTING STATION</span>
                  <select name="stationId" required>${stationOptions}</select>
                </label>
                <div class="group-dialog-options">
                  <label class="group-dialog-field">
                    <span>SECTION LENGTH</span>
                    <div class="group-dialog-number">
                      <input name="distanceKm" type="number" min="0.1" step="0.1" value="${DEFAULT_SECTION_DISTANCE_KM}" required />
                      <span>km</span>
                    </div>
                  </label>
                  <label class="group-dialog-field">
                    <span>SECTION SPEED</span>
                    <div class="group-dialog-number">
                      <input name="speedKmh" type="number" min="1" step="1" value="${DEFAULT_SECTION_SPEED_KMH}" required />
                      <span>km/h</span>
                    </div>
                  </label>
                  <label class="group-dialog-field">
                    <span>SECTION TRACKS</span>
                    <input name="sectionTracks" type="number" min="${MIN_TRACKS}" max="${MAX_TRACKS}" step="1" value="${DEFAULT_SECTION_TRACKS}" required />
                  </label>
                </div>
                <p class="group-dialog-help">
                  This creates a section between the new station and the selected existing station.
                </p>
              `}
            ${error ? `<p class="group-dialog-error" role="alert">${escapeHtml(error)}</p>` : ''}
            <div class="group-dialog-actions">
              <button class="button button-secondary" type="button" data-action="station-dialog-back">Back</button>
              <button class="button button-secondary" type="button" data-action="close-station-dialog">Cancel</button>
              ${network.stations.length === 0
                ? ''
                : '<button class="button button-primary" type="submit">Add station</button>'}
            </div>
          </form>
        </section>
      </div>
    `;
  }

  const currentDraft = draft ?? { name: '', tracks: DEFAULT_STATION_TRACKS, lines: [] };
  const draftLines = currentDraft.lines ?? [];
  const existingLines = getExistingLineNumbers(network);
  return `
    <div class="group-dialog-backdrop">
      <section class="group-dialog" role="dialog" aria-modal="true" aria-labelledby="add-station-title">
        <div class="group-dialog-header">
          <div>
            <div class="eyebrow"><span class="eyebrow-line"></span> STEP 1 OF 2</div>
            <h2 id="add-station-title">Add station</h2>
          </div>
          <button class="group-dialog-close" type="button" data-action="close-station-dialog" aria-label="Close dialog">×</button>
        </div>
        <form data-form="station-step-1">
          <label class="group-dialog-field">
            <span>STATION NAME</span>
            <input id="station-name" name="name" placeholder="Kőbánya-Kispest" required maxlength="100" value="${escapeHtml(currentDraft.name)}" />
          </label>
          <div class="group-dialog-options">
            <label class="group-dialog-field">
              <span>NUMBER OF TRACKS</span>
              <input name="tracks" type="number" min="${MIN_TRACKS}" max="${MAX_TRACKS}" step="1" value="${currentDraft.tracks}" required />
            </label>
            <div class="group-dialog-field">
              <span>LINE NUMBERS (OPTIONAL)</span>
              <div class="line-picker line-picker-dialog">
                <div class="line-chip-list">
                  ${renderRemovableLineBadges(draftLines, 'remove-dialog-line')}
                </div>
                <select data-line-picker-dialog aria-label="Add line number to new station">
                  ${renderLinePickerOptions(existingLines, draftLines)}
                </select>
              </div>
            </div>
          </div>
          <p class="group-dialog-help">
            First add the station details, then connect it to an existing station with a new section. Select existing lines or create a new line number.
          </p>
          ${error ? `<p class="group-dialog-error" role="alert">${escapeHtml(error)}</p>` : ''}
          <div class="group-dialog-actions">
            <button class="button button-secondary" type="button" data-action="close-station-dialog">Cancel</button>
            <button class="button button-primary" type="submit">Continue to connection</button>
          </div>
        </form>
      </section>
    </div>
  `;
};

/**
 * @param {Network} network
 * @param {string} error
 * @returns {string}
 */
const renderSectionDialog = (network, error) => {
  const stations = [...network.stations].sort((left, right) => left.name.localeCompare(right.name));
  /** @param {string} selectedId @returns {string} */
  const options = (selectedId) => stations.map((station) => `
    <option value="${escapeHtml(station.id)}" ${selectedAttr('', station.id === selectedId)}>
      ${escapeHtml(station.name)}
    </option>
  `).join('');
  const defaultFrom = stations[0]?.id ?? '';
  const defaultTo = stations[1]?.id ?? '';
  return `
    <div class="group-dialog-backdrop">
      <section class="group-dialog" role="dialog" aria-modal="true" aria-labelledby="section-dialog-title">
        <div class="group-dialog-header">
          <div>
            <div class="eyebrow"><span class="eyebrow-line"></span> NEW SECTION</div>
            <h2 id="section-dialog-title">Connect stations</h2>
          </div>
          <button class="group-dialog-close" type="button" data-action="close-section-dialog" aria-label="Close dialog">×</button>
        </div>
        <form data-form="section-dialog">
          <div class="group-dialog-options">
            <label class="group-dialog-field">
              <span>FROM STATION</span>
              <select id="section-from" name="fromStationId" required>${options(defaultFrom)}</select>
            </label>
            <label class="group-dialog-field">
              <span>TO STATION</span>
              <select name="toStationId" required>${options(defaultTo)}</select>
            </label>
          </div>
          <div class="group-dialog-options">
            <label class="group-dialog-field">
              <span>SECTION LENGTH</span>
              <div class="group-dialog-number">
                <input name="distanceKm" type="number" min="0.1" step="0.1" value="${DEFAULT_SECTION_DISTANCE_KM}" required />
                <span>km</span>
              </div>
            </label>
            <label class="group-dialog-field">
              <span>SECTION SPEED</span>
              <div class="group-dialog-number">
                <input name="speedKmh" type="number" min="1" step="1" value="${DEFAULT_SECTION_SPEED_KMH}" required />
                <span>km/h</span>
              </div>
            </label>
            <label class="group-dialog-field">
              <span>SECTION TRACKS</span>
              <input name="tracks" type="number" min="${MIN_TRACKS}" max="${MAX_TRACKS}" step="1" value="${DEFAULT_SECTION_TRACKS}" required />
            </label>
          </div>
          <p class="group-dialog-help">Adds a bidirectional section between two existing stations. It inherits any line numbers shared by both stations.</p>
          ${error ? `<p class="group-dialog-error" role="alert">${escapeHtml(error)}</p>` : ''}
          <div class="group-dialog-actions">
            <button class="button button-secondary" type="button" data-action="close-section-dialog">Cancel</button>
            <button class="button button-primary" type="submit">Add section</button>
          </div>
        </form>
      </section>
    </div>
  `;
};

/**
 * @param {import('./types.js').AppDialog} dialog
 * @returns {string}
 */
const renderAppDialog = (dialog) => {
  const isPrompt = dialog.kind === 'prompt';
  const heading = isPrompt
    ? 'INPUT'
    : (dialog.danger ? 'CONFIRM DELETE' : 'CONFIRM');
  return `
    <div class="group-dialog-backdrop app-dialog-backdrop">
      <section class="group-dialog app-dialog${dialog.danger ? ' is-danger' : ''}" role="dialog" aria-modal="true" aria-labelledby="app-dialog-title"${dialog.message ? ' aria-describedby="app-dialog-message"' : ''}>
        <div class="group-dialog-header">
          <div>
            <div class="eyebrow"><span class="eyebrow-line"></span> ${heading}</div>
            <h2 id="app-dialog-title">${escapeHtml(dialog.title)}</h2>
          </div>
          <button class="group-dialog-close" type="button" data-action="close-app-dialog" aria-label="Close dialog">×</button>
        </div>
        <form data-form="app-dialog">
          ${dialog.message
            ? `<p class="app-dialog-message" id="app-dialog-message">${escapeHtml(dialog.message)}</p>`
            : ''}
          ${isPrompt
            ? `
              <label class="group-dialog-field">
                <span>${escapeHtml(dialog.label ?? '')}</span>
                <input
                  id="app-dialog-input"
                  name="value"
                  type="text"
                  value="${escapeHtml(dialog.value ?? '')}"
                  placeholder="${escapeHtml(dialog.placeholder ?? '')}"
                  maxlength="100"
                  autocomplete="off"
                />
              </label>
            `
            : ''}
          ${dialog.error ? `<p class="group-dialog-error" role="alert">${escapeHtml(dialog.error)}</p>` : ''}
          <div class="group-dialog-actions">
            <button class="button button-secondary" type="button" data-action="close-app-dialog">Cancel</button>
            <button class="button ${dialog.danger ? 'button-danger-solid' : 'button-primary'}" type="submit">${escapeHtml(dialog.confirmLabel ?? 'OK')}</button>
          </div>
        </form>
      </section>
    </div>
  `;
};

/**
 * @param {object} options
 * @param {Network} options.network
 * @param {PathLeg[]} options.route
 * @param {string} options.originStationId
 * @param {string} options.terminusStationId
 * @param {{ append: string, rebuild: string, undo: string, clear: string, suggest: string }} options.actions
 * @param {string} [options.extraActionsMarkup]
 * @param {string} [options.help]
 * @returns {string}
 */
const renderRouteBuilder = ({
  network,
  route,
  originStationId,
  terminusStationId,
  actions,
  extraActionsMarkup = '',
  help = 'Choose each connected station in order. Click any station in the path to rebuild from there.',
}) => {
  const draftStations = route.length > 0
    ? getPathGeometry(network, route)?.stations ?? []
    : [];
  const routeMetrics = route.length > 0 ? getRouteGeometry(network, route) : null;
  const currentStationId = draftStations.length > 0
    ? draftStations[draftStations.length - 1].id
    : originStationId;
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  /** @param {string} stationId @returns {string} */
  const stationName = (stationId) => stationById.get(stationId)?.name ?? stationId;
  const sortedStations = [...network.stations].sort((left, right) => (
    left.name.localeCompare(right.name)
  ));
  /** @param {string} selectedId @returns {string} */
  const stationOptions = (selectedId) => `
    <option value="">Select station</option>
    ${sortedStations.map((station) => `
      <option value="${escapeHtml(station.id)}" ${station.id === selectedId ? 'selected' : ''}>
        ${escapeHtml(station.name)}
      </option>
    `).join('')}
  `;

  const endpointsReady = originStationId !== '' && terminusStationId !== ''
    && originStationId !== terminusStationId;
  const nextChoices = getRouteNextChoices(
    network,
    route,
    originStationId,
    terminusStationId,
  );
  const routeComplete = draftStations.length >= 2 && currentStationId === terminusStationId;
  let routeStatus = '';
  let routeStatusTone = '';
  if (!originStationId || !terminusStationId) {
    routeStatus = 'Choose an origin and terminus, then pick each next station along the path.';
  } else if (originStationId === terminusStationId) {
    routeStatus = 'Origin and terminus must be different.';
    routeStatusTone = 'error';
  } else if (routeComplete) {
    routeStatus = `Route reaches ${stationName(terminusStationId)}.`;
    routeStatusTone = 'complete';
  } else if (nextChoices.length === 0) {
    routeStatus = `No unused connection from ${stationName(currentStationId)} can still reach ${stationName(terminusStationId)}. Undo or rebuild from an earlier station.`;
    routeStatusTone = 'error';
  }

  const stationChainMarkup = draftStations.length >= 2
    ? `
      <div class="route-stop-list" aria-label="Route stations">
        ${draftStations.map((station, index) => {
          if (index === 0) {
            return `<span class="route-stop route-stop-origin">${escapeHtml(station.name)}</span>`;
          }
          const isCurrent = index === draftStations.length - 1;
          const className = [
            'route-stop',
            'route-stop-editable',
            isCurrent && routeComplete ? 'route-stop-terminus' : '',
            isCurrent && !routeComplete ? 'route-stop-current' : '',
          ].filter(Boolean).join(' ');
          return `${index > 0 ? '<span class="route-stop-arrow">→</span>' : ''}<button type="button" class="${className}" data-action="${actions.rebuild}" data-stop-index="${index}" title="Rebuild route from ${escapeHtml(station.name)}" aria-label="Rebuild route from ${escapeHtml(station.name)}">${escapeHtml(station.name)}</button>`;
        }).join('')}
      </div>
    `
    : '';

  const nextChoicesMarkup = endpointsReady && !routeComplete
    ? `
      <div class="route-next">
        <span class="continuation-label">NEXT FROM ${escapeHtml(stationName(currentStationId))}</span>
        <div class="continuation-list">
          ${nextChoices.map((choice) => {
            const name = stationName(choice.toStationId);
            return `
              <button
                class="continuation-chip"
                type="button"
                data-action="${actions.append}"
                data-station-id="${escapeHtml(choice.toStationId)}"
                title="Add ${escapeHtml(name)}"
              >
                <span class="continuation-add">＋</span>
                <span>${escapeHtml(name)}</span>
                ${choice.toStationId === terminusStationId ? '<span class="continuation-finish">TERMINUS</span>' : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `
    : '';

  return `
    <div class="route-draft">
      <div class="route-draft-head">
        <span class="group-settings-heading">ROUTE</span>
        <span class="route-composer-route">${routeMetrics
          ? `${draftStations.length} STATIONS · ${formatNumber(routeMetrics.totalDistance)} KM`
          : 'NO ROUTE'}</span>
      </div>
      <div class="route-draft-selects">
        <label class="group-dialog-field">
          <span>ORIGIN</span>
          <select data-route-draft-field="originStationId" aria-label="Train origin">
            ${stationOptions(originStationId)}
          </select>
        </label>
        <label class="group-dialog-field">
          <span>TERMINUS</span>
          <select data-route-draft-field="terminusStationId" aria-label="Train terminus">
            ${stationOptions(terminusStationId)}
          </select>
        </label>
      </div>
      ${stationChainMarkup}
      ${nextChoicesMarkup}
      ${routeStatus ? `<p class="route-status${routeStatusTone ? ` route-status-${routeStatusTone}` : ''}" role="${routeStatusTone === 'error' ? 'alert' : 'status'}">${escapeHtml(routeStatus)}</p>` : ''}
      <div class="route-draft-actions">
        <div class="route-draft-tools">
          <button
            class="route-tool-button"
            type="button"
            data-action="${actions.suggest}"
            ${endpointsReady ? '' : 'disabled'}
            title="Replace the path with the shortest connection between origin and terminus"
          >Suggest shortest</button>
          <button class="route-tool-button" type="button" data-action="${actions.undo}" ${route.length > 0 ? '' : 'disabled'}>Undo</button>
          <button class="route-tool-button" type="button" data-action="${actions.clear}" ${route.length > 0 ? '' : 'disabled'}>Clear</button>
        </div>
        ${extraActionsMarkup}
      </div>
      <p class="group-dialog-help">${escapeHtml(help)}</p>
    </div>
  `;
};

/**
 * @param {Network} network
 * @param {string | null} selectedTrainGroupId
 * @param {WorkspaceViewState} state
 * @returns {string}
 */
const renderTimetablePanel = (network, selectedTrainGroupId, state) => {
  const trainGroups = [...network.trainGroups].sort((left, right) => (
    left.id.localeCompare(right.id, undefined, { numeric: true })
  ));

  const trainCards = trainGroups.map((train) => {
    const route = getTrainRouteStations(network, train);
    const departure = train.timetable[0].arrival;
    const arrival = train.timetable[train.timetable.length - 1].arrival;
    const lastDeparture = formatTime(
      parseTime(departure) + (train.serviceCount - 1) * train.intervalMinutes,
    );
    const selected = train.id === selectedTrainGroupId;

    return `
      <div class="train-card${selected ? ' selected' : ''}" data-train-id="${escapeHtml(train.id)}">
        <button class="train-card-main" data-action="select-train" aria-pressed="${selected}">
          <span class="train-card-code">${escapeHtml(train.name)}</span>
          <span class="train-card-route">${escapeHtml(route[0].name)} → ${escapeHtml(route[route.length - 1].name)}</span>
          <span class="train-card-meta">${departure}–${lastDeparture} · every ${train.intervalMinutes} min · ${train.serviceCount} services</span>
          <span class="train-card-meta">Journey ${arrival}</span>
        </button>
        <button class="train-card-delete" data-action="delete-train" aria-label="Delete group ${escapeHtml(train.name)}">×</button>
      </div>
    `;
  }).join('');

  const activeTrain = trainGroups.find((train) => train.id === selectedTrainGroupId);

  const editorMarkup = !activeTrain
    ? '<div class="empty-state">Add a train group to build a timetable.</div>'
    : (() => {
      const rows = projectTimetableRows(network, activeTrain);
      const summary = calculateTimetableSummary(rows);
      const actualOriginStationId = activeTrain.route[0]?.fromStationId ?? '';
      const actualTerminusStationId = activeTrain.route[activeTrain.route.length - 1]?.toStationId ?? '';
      const hasDraft = state.trainRouteDraftGroupId === activeTrain.id;
      const draftRoute = hasDraft ? state.trainRouteDraftRoute : activeTrain.route;
      const draftOriginStationId = hasDraft
        ? state.trainRouteDraftOriginStationId
        : actualOriginStationId;
      const draftTerminusStationId = hasDraft
        ? state.trainRouteDraftTerminusStationId
        : actualTerminusStationId;
      const routeIsDirty = draftRoute.length !== activeTrain.route.length
        || draftRoute.some((leg, index) => {
          const actual = activeTrain.route[index];
          return !actual
            || actual.sectionId !== leg.sectionId
            || actual.fromStationId !== leg.fromStationId
            || actual.toStationId !== leg.toStationId;
        });
      const draftGeometry = draftRoute.length > 0 ? getPathGeometry(network, draftRoute) : null;
      const draftStations = draftGeometry?.stations ?? [];
      const draftComplete = draftStations.length >= 2
        && draftStations[0].id === draftOriginStationId
        && draftStations[draftStations.length - 1].id === draftTerminusStationId
        && new Set(draftStations.map((station) => station.id)).size === draftStations.length;
      const canApplyRoute = routeIsDirty && draftComplete;
      const routeBuilderMarkup = renderRouteBuilder({
        network,
        route: draftRoute,
        originStationId: draftOriginStationId,
        terminusStationId: draftTerminusStationId,
        actions: {
          append: 'append-train-route',
          rebuild: 'rebuild-train-route',
          undo: 'undo-train-route',
          clear: 'clear-train-route',
          suggest: 'suggest-train-route',
        },
        extraActionsMarkup: `
          <div class="route-draft-tools">
            <button class="route-tool-button" type="button" data-action="reset-train-route" ${routeIsDirty ? '' : 'disabled'}>Reset</button>
            <button class="route-tool-button route-tool-primary" type="button" data-action="apply-train-route" ${canApplyRoute ? '' : 'disabled'}>Apply route</button>
          </div>
        `,
        help: routeIsDirty
          ? 'Draft only — click Apply route to update the timetable. Timings are kept for stations that remain.'
          : 'Choose each connected station in order. Click any station in the path to rebuild from there.',
      });
      const timetableRowsMarkup = rows.map(({
        station,
        row,
        departure,
      }, index) => {
        const isFirst = index === 0;
        const isLast = index === rows.length - 1;
        const next = rows[index + 1];
        const stops = row.stops !== false;
        const stationMarkup = `
          <div class="timetable-row${stops ? '' : ' no-stop'}" data-row-index="${index}" data-station-id="${escapeHtml(station.id)}">
            <div class="station-name">${escapeHtml(station.name)}</div>
            <div class="time-stack">
              ${stops
                ? `
                  <span class="time-cell"><strong>${isFirst ? '—' : row.arrival}</strong></span>
                  <span class="time-cell"><strong class="${isFirst ? 'teal' : ''}">${isLast ? '—' : departure}</strong></span>
                `
                : `
                  <span class="time-cell time-cell-single"><strong class="${isFirst ? 'teal' : ''}">${isFirst ? departure : row.arrival}</strong></span>
                `}
            </div>
            <div class="field-with-unit dwell-field">
              ${isFirst || isLast || !stops
                ? '<span class="field-unit">—</span>'
                : `<input
                    class="time-field"
                    data-timetable-field="dwell"
                    type="number"
                    min="0"
                    step="1"
                    value="${row.dwell}"
                    aria-label="Dwell at ${escapeHtml(station.name)}"
                  /><span class="field-unit">min</span>`}
            </div>
            <div class="stops-field">
              <select
                class="time-field stops-input ${stops ? 'stop-yes' : 'stop-no'}"
                data-timetable-field="stops"
                aria-label="Stops at ${escapeHtml(station.name)}"
              >
                <option value="true" ${stops ? 'selected' : ''}>Yes</option>
                <option value="false" ${stops ? '' : 'selected'}>No</option>
              </select>
            </div>
          </div>
        `;
        const segmentMarkup = next
          ? `
            <div class="timetable-segment-row" data-row-index="${index + 1}" data-station-id="${escapeHtml(next.station.id)}">
              <div class="field-with-unit segment-running">
                <span class="run-value" title="Calculated running time including section stops">${formatSeconds(next.calculatedRunSeconds)}</span>
              </div>
              <div class="field-with-unit segment-reserve">
                <input
                  class="time-field"
                  data-timetable-field="reserveTime"
                  type="number"
                  min="0"
                  step="1"
                  value="${next.row.reserveTime}"
                  aria-label="Reserve time to ${escapeHtml(next.station.name)}"
                /><span class="field-unit">min</span>
              </div>
              <div class="field-with-unit segment-stops">
                <input
                  class="time-field"
                  data-timetable-field="sectionStops"
                  type="number"
                  min="0"
                  step="1"
                  value="${next.row.sectionStops ?? 0}"
                  aria-label="Stops between ${escapeHtml(station.name)} and ${escapeHtml(next.station.name)}"
                /><span class="field-unit">stops</span>
              </div>
            </div>
          `
          : '';
        return stationMarkup + segmentMarkup;
      }).join('');

      return `
        <div class="section-intro">
          <div>
            <h2>Group timetable</h2>
          </div>
          <div class="section-actions timetable-route-actions">
            <label class="train-name-input">
              <span>GROUP</span>
              <input id="train-name" data-train-field="name" value="${escapeHtml(activeTrain.name)}" aria-label="Train group name" />
            </label>
            <button class="button button-secondary" data-action="reverse-train">⇄ Reverse direction</button>
          </div>
        </div>
        ${routeBuilderMarkup}
        <div class="group-settings">
          <div class="group-settings-section">
            <span class="group-settings-heading">SCHEDULE</span>
            <div class="group-settings-fields">
              <label class="group-setting">
                <span>SERVICES</span>
                <input data-train-field="serviceCount" type="number" min="1" max="${MAX_GROUP_SERVICES}" step="1" value="${activeTrain.serviceCount}" aria-label="Total services in group" />
              </label>
              <label class="group-setting">
                <span>INTERVAL</span>
                <div class="group-dialog-number">
                  <input data-train-field="intervalMinutes" type="number" min="1" max="${MAX_GROUP_INTERVAL_MINUTES}" step="1" value="${activeTrain.intervalMinutes}" aria-label="Minutes between services" />
                  <span>min</span>
                </div>
              </label>
            </div>
          </div>
          <div class="group-settings-section group-settings-dynamics">
            <span class="group-settings-heading">TRAIN DYNAMICS</span>
            <div class="group-settings-fields">
              <label class="group-setting">
                <span>ACCELERATION</span>
                <div class="group-dialog-number">
                  <input data-train-field="acceleration" type="number" min="${MIN_ACCELERATION}" step="0.1" value="${activeTrain.acceleration ?? DEFAULT_ACCELERATION}" aria-label="Train acceleration in metres per second squared" />
                  <span>m/s²</span>
                </div>
              </label>
              <label class="group-setting">
                <span>DECELERATION</span>
                <div class="group-dialog-number">
                  <input data-train-field="deceleration" type="number" min="${MIN_DECELERATION}" step="0.1" value="${activeTrain.deceleration ?? DEFAULT_DECELERATION}" aria-label="Train deceleration in metres per second squared" />
                  <span>m/s²</span>
                </div>
              </label>
            </div>
          </div>
        </div>
        <div class="timetable-summary">
          <div class="summary-item">
            <span class="summary-label">DEPARTURE</span>
            <div class="departure-stepper">
              <button
                class="departure-step"
                type="button"
                data-action="step-departure"
                data-step="-1"
                aria-label="Depart one minute earlier"
              >‹</button>
              <input
                class="global-departure-input"
                data-train-field="departure"
                type="time"
                value="${summary.departure}"
                aria-label="Origin departure time"
              />
              <button
                class="departure-step"
                type="button"
                data-action="step-departure"
                data-step="1"
                aria-label="Depart one minute later"
              >›</button>
            </div>
          </div>
          <span class="summary-divider"></span>
          <div class="summary-item">
            <span class="summary-label">ARRIVAL</span>
            <span class="summary-value">${summary.arrival}</span>
          </div>
          <span class="summary-divider"></span>
          <div class="summary-item">
            <span class="summary-label">JOURNEY TIME</span>
            <span class="summary-value">${durationLabel(summary.journeyMinutes)}</span>
          </div>
          <span class="summary-divider"></span>
          <div class="summary-item">
            <span class="summary-label">TOTAL DWELL</span>
            <span class="summary-value">${summary.totalDwell} min</span>
          </div>
        </div>
        <div class="table-card timetable-card">
          <div class="table-header timetable-grid">
            <span>STATION</span>
            <span class="time-stack time-stack-header"><span>ARRIVAL</span><span>DEPARTURE</span></span>
            <span>RESERVE TIME</span><span>DWELL</span><span>STOPS</span>
          </div>
          <div>${timetableRowsMarkup}</div>
        </div>
      `;
    })();

  return `
    <section class="view-panel">
      <div class="section-intro">
        <div>
          <h2>Train groups</h2>
        </div>
        <button class="button button-primary" data-action="add-train"><span>＋</span> Add train group</button>
      </div>
      ${trainGroups.length > 0 ? `<div class="train-list">${trainCards}</div>` : ''}
      ${editorMarkup}
    </section>
  `;
};

/** @param {WorkspaceViewState} state @returns {string} */
const renderTrainGroupDialog = (state) => {
  const { network } = state;
  const draftRoute = state.groupDialogRoute ?? [];
  const routeMarkup = renderRouteBuilder({
    network,
    route: draftRoute,
    originStationId: state.groupDialogOriginStationId,
    terminusStationId: state.groupDialogTerminusStationId,
    actions: {
      append: 'append-group-route',
      rebuild: 'rebuild-group-route',
      undo: 'undo-group-route',
      clear: 'clear-group-route',
      suggest: 'suggest-group-route',
    },
  });

  return `
    <div class="group-dialog-backdrop">
      <section class="group-dialog" role="dialog" aria-modal="true" aria-labelledby="group-dialog-title">
        <div class="group-dialog-header">
          <div>
            <div class="eyebrow"><span class="eyebrow-line"></span> NEW SERVICE PATTERN</div>
            <h2 id="group-dialog-title">Create train group</h2>
          </div>
          <button class="group-dialog-close" type="button" data-action="close-group-dialog" aria-label="Close dialog">×</button>
        </div>
        <form data-form="train-group">
          <label class="group-dialog-field">
            <span>TRAIN CODE OR NAME</span>
            <input id="group-name" name="name" placeholder="Z72E" required maxlength="100" />
          </label>
          ${routeMarkup}
          <div class="group-dialog-options">
            <label class="group-dialog-field">
              <span>FIRST DEPARTURE</span>
              <div class="group-dialog-number">
                <input name="startTime" type="time" value="${DEFAULT_GROUP_DEPARTURE}" required />
              </div>
            </label>
            <label class="group-dialog-field">
              <span>TOTAL SERVICES</span>
              <input name="serviceCount" type="number" min="1" max="${MAX_GROUP_SERVICES}" step="1" value="1" required />
            </label>
            <label class="group-dialog-field">
              <span>INTERVAL</span>
              <div class="group-dialog-number">
                <input name="intervalMinutes" type="number" min="1" max="${MAX_GROUP_INTERVAL_MINUTES}" step="1" value="${DEFAULT_GROUP_INTERVAL}" required />
                <span>min</span>
              </div>
            </label>
          </div>
          ${state.groupDialogError ? `<p class="group-dialog-error" role="alert">${escapeHtml(state.groupDialogError)}</p>` : ''}
          <div class="group-dialog-actions">
            <button class="button button-secondary" type="button" data-action="close-group-dialog">Cancel</button>
            <button class="button button-primary" type="submit">Create group</button>
          </div>
        </form>
      </section>
    </div>
  `;
};

/**
 * @param {Network} network
 * @param {string | null} selectedTrainGroupId
 * @returns {string}
 */
const renderGraphPanel = (network, selectedTrainGroupId) => {
  const trainGroups = [...network.trainGroups].sort((left, right) => (
    left.id.localeCompare(right.id, undefined, { numeric: true })
  ));
  if (trainGroups.length === 0) {
    return `
      <section class="view-panel">
        <div class="section-intro graph-intro">
          <div>
            <h2>Train graph</h2>
          </div>
        </div>
        <div class="empty-state">Add at least one train group to render the time–distance graph.</div>
      </section>
    `;
  }
  const activeGroup = trainGroups.find((group) => group.id === selectedTrainGroupId) ?? trainGroups[0];
  const route = getTrainRouteStations(network, activeGroup);
  const groupOptions = trainGroups.map((group) => {
    const groupRoute = getTrainRouteStations(network, group);
    const label = `${group.name}: ${groupRoute[0].name} → ${groupRoute[groupRoute.length - 1].name}`;
    return `
      <option value="${escapeHtml(group.id)}" ${group.id === activeGroup.id ? 'selected' : ''}>
        ${escapeHtml(label)}
      </option>
    `;
  }).join('');

  const legendMarkup = `
    <span class="legend-stations"><span class="legend-dot"></span>Stations</span>
    <span class="legend-stations"><span class="legend-ring"></span>Continues outside route</span>
  `;

  return `
    <section class="view-panel">
      <div class="section-intro graph-intro">
        <div>
          <h2>Train graph · ${escapeHtml(route[0].name)} → ${escapeHtml(route[route.length - 1].name)}</h2>
        </div>
        <div class="graph-actions">
          <label class="train-route-field graph-route-field">
            <span>REFERENCE ROUTE</span>
            <select data-graph-field="trainGroupId" aria-label="Reference train group">
              ${groupOptions}
            </select>
          </label>
          <div class="legend">${legendMarkup}</div>
          <button class="button button-secondary" data-action="download-svg"><span>↓</span> Download SVG</button>
        </div>
      </div>
      <div class="graph-card">
        <div class="chart-wrap">
          <svg id="train-chart" role="img" aria-label="Train time-distance graph"></svg>
        </div>
      </div>
    </section>
  `;
};

/**
 * @param {Network} network
 * @param {WorkspaceViewState} state
 * @returns {string}
 */
const renderMapPanel = (network, state) => {
  const lines = getNetworkLines(network);
  if (network.stations.length === 0) {
    return `
      <section class="view-panel">
        <div class="section-intro graph-intro">
          <div>
            <h2>Network map</h2>
          </div>
        </div>
        <div class="empty-state">Add stations to render the network map.</div>
      </section>
    `;
  }
  const legendMarkup = lines.map(({ label, color }) => `
    <span class="legend-stations">
      <span class="map-legend-swatch" style="background:${color}"></span>Line ${escapeHtml(label)}
    </span>
  `).join('');
  const activeMode = MAP_MODES.find((mode) => mode.id === state.mapMode) ?? MAP_MODES[0];
  const modeOptions = MAP_MODES.map((mode) => `
    <option value="${mode.id}" ${mode.id === activeMode?.id ? 'selected' : ''}>${escapeHtml(mode.label)}</option>
  `).join('');
  const lineLabels = lines.map(({ label }) => label);
  const activeFocus = lineLabels.includes(state.mapFocusLine)
    ? state.mapFocusLine
    : lineLabels[0] ?? '';
  const focusOptions = lines.map(({ label }) => `
    <option value="${escapeHtml(label)}" ${label === activeFocus ? 'selected' : ''}>Line ${escapeHtml(label)}</option>
  `).join('');
  const focusField = activeMode?.id === 'line-filter' && lines.length > 0
    ? `
      <label class="train-route-field map-mode-field">
        <span>HIGHLIGHT LINE</span>
        <select data-map-field="focusLine" aria-label="Highlighted line">
          ${focusOptions}
        </select>
      </label>
    `
    : '';

  return `
    <section class="view-panel">
      <div class="section-intro graph-intro">
        <div>
          <div class="eyebrow"><span class="eyebrow-line"></span> MAP</div>
          <h2>Network map</h2>
          <p>${network.stations.length} stations · ${network.sections.length} sections</p>
        </div>
        <div class="graph-actions map-actions">
          <label class="train-route-field map-mode-field">
            <span>MAP STYLE</span>
            <select data-map-field="mapMode" aria-label="Network map style">
              ${modeOptions}
            </select>
          </label>
          ${focusField}
          ${legendMarkup ? `<div class="legend">${legendMarkup}</div>` : ''}
        </div>
      </div>
      <p class="map-mode-description">${escapeHtml(activeMode?.description ?? '')}</p>
      <div class="graph-card map-card">
        <div class="map-wrap">
          <svg id="network-map" role="img" aria-label="Network map"></svg>
        </div>
      </div>
    </section>
  `;
};

/** @param {WorkspaceViewState} state @returns {string} */
const renderWorkspace = (state) => {
  const {
    networkSlug,
    view,
    network,
    selectedTrainGroupId,
    saveStatus,
    saveError,
    toast,
  } = state;
  const stats = calculateInfrastructureStats(network);

  const navMarkup = WORKSPACE_VIEWS.map((item) => {
    const href = `/${encodeURIComponent(networkSlug)}?view=${item.id}`;
    return `
      <a
        class="nav-item${item.id === view ? ' active' : ''}"
        href="${href}"
        title="${item.label}"
        aria-label="${item.label}"
        data-nav
      >
        <span class="nav-icon">${item.icon}</span>
      </a>
    `;
  }).join('');

  const panelMarkup = view === 'infrastructure'
    ? renderInfrastructurePanel(network)
    : view === 'timetable'
      ? renderTimetablePanel(network, selectedTrainGroupId, state)
      : view === 'graph'
        ? renderGraphPanel(network, selectedTrainGroupId)
        : renderMapPanel(network, state);

  return `
    <div class="app-shell${view === 'graph' ? ' graph-view' : ''}">
      <aside class="sidebar">
        <div class="brand">
          <a class="brand-mark" href="/" aria-label="Go to all networks" title="All networks" data-nav>
            <span></span><span></span><span></span>
          </a>
        </div>
        <nav class="main-nav" aria-label="Workspace">${navMarkup}</nav>
      </aside>
      <main class="main-content">
        <header class="topbar">
          <div class="breadcrumb">
            <strong>${escapeHtml(network.name)}</strong>
            <span class="topbar-meta">${network.stations.length} stations · ${network.sections.length} sections · ${formatNumber(stats.totalDistance)} km</span>
          </div>
          <div class="topbar-actions">
            <span class="saved-state${saveError ? ' is-error' : ''}">
              <span class="saved-dot"></span>
              <span>${escapeHtml(saveStatus)}</span>
            </span>
          </div>
        </header>
        ${panelMarkup}
      </main>
      ${toast
        ? `<div class="toast is-error" role="status">${escapeHtml(toast.message)}</div>`
        : ''}
      ${state.stationDialogOpen ? renderStationDialog(network, state) : ''}
      ${state.sectionDialogOpen ? renderSectionDialog(network, state.sectionDialogError) : ''}
      ${state.groupDialogOpen ? renderTrainGroupDialog(state) : ''}
      ${state.dialog ? renderAppDialog(state.dialog) : ''}
    </div>
  `;
};

/** @param {HomeState} state @returns {string} */
const renderHome = (state) => {
  const cards = state.networks.map((network) => `
    <article class="network-card" data-network-slug="${escapeHtml(network.slug)}">
      <div class="network-card-body">
        <h2>${escapeHtml(network.name)}</h2>
        <span class="network-card-slug">/${escapeHtml(network.slug)}</span>
        <p class="topbar-meta">${network.stationCount} stations · ${network.sectionCount} sections · ${network.trainGroupCount} train groups</p>
      </div>
      <div class="network-card-actions">
        <a class="button button-primary" href="/${encodeURIComponent(network.slug)}" data-nav>Open</a>
        <button
          class="button button-secondary"
          type="button"
          data-action="duplicate-network"
          data-network-slug="${escapeHtml(network.slug)}"
          ${state.pending ? 'disabled' : ''}
        >Duplicate</button>
        <button
          class="button button-secondary"
          type="button"
          data-action="rename-network"
          data-network-slug="${escapeHtml(network.slug)}"
          ${state.pending ? 'disabled' : ''}
        >Rename</button>
        <button
          class="button button-danger"
          type="button"
          data-action="delete-network"
          data-network-slug="${escapeHtml(network.slug)}"
          ${state.pending ? 'disabled' : ''}
        >Delete</button>
      </div>
    </article>
  `).join('');

  return `
    <main class="home-view">
      <header class="home-header">
        <div class="brand">
          <div class="brand-mark"><span></span><span></span><span></span></div>
          <div><strong>RailGraph</strong><small>TRAIN GRAPH CREATOR</small></div>
        </div>
        <button
          class="button button-primary"
          type="button"
          data-action="new-network"
          ${state.pending ? 'disabled' : ''}
        ><span>＋</span> New network</button>
      </header>
      <div class="eyebrow"><span class="eyebrow-line"></span> NETWORKS</div>
      <h1>Choose a network</h1>
      <p class="home-subtitle">Open a network to edit its infrastructure, timetables, and charts.</p>
      ${state.error ? `<p class="home-error" role="alert">${escapeHtml(state.error)}</p>` : ''}
      ${state.loading
        ? '<div class="empty-state">Loading networks…</div>'
        : state.networks.length > 0
          ? `<div class="network-list">${cards}</div>`
          : '<div class="empty-state">No networks yet. Create one to get started.</div>'}
      ${state.dialog ? renderAppDialog(state.dialog) : ''}
    </main>
  `;
};

/** @param {AppState} state @returns {string} */
export const renderApp = (state) => {
  if (state.page === 'error') return renderErrorView(state.error);
  if (state.page === 'home') return renderHome(state);
  if (state.loading || !state.network) {
    return '<main class="loading-view"><div class="empty-state">Loading network…</div></main>';
  }
  return renderWorkspace({ ...state, network: state.network });
};
