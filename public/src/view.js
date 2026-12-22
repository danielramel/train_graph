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
  getTrainRoute,
  getTrainStations,
  projectTimetableRows,
} from './domain.js';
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
/** @typedef {import('./types.js').LineSummary} LineSummary */
/** @typedef {import('./types.js').Project} Project */
/** @typedef {import('./types.js').WorkspaceViewState} WorkspaceViewState */

const WORKSPACE_VIEWS = Object.freeze([
  { id: 'infrastructure', icon: '▥', label: 'Infrastructure' },
  { id: 'timetable', icon: '◷', label: 'Timetable' },
  { id: 'graph', icon: '⌁', label: 'Train graph' },
]);

export const DEFAULT_GROUP_DEPARTURE = '06:40';
export const DEFAULT_GROUP_INTERVAL = DEFAULT_GROUP_INTERVAL_MINUTES;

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
    <a class="button button-primary" href="/" data-nav>Back to projects</a>
  </main>
`;

/** @param {LineSummary[]} lines @param {boolean} loading @returns {string} */
const renderLinePicker = (lines, loading) => `
  <main class="line-picker">
    <div class="brand">
      <div class="brand-mark"><span></span><span></span><span></span></div>
      <div><strong>RailGraph</strong><small>TRAIN GRAPH CREATOR</small></div>
    </div>
    <div class="line-picker-header">
      <div class="eyebrow"><span class="eyebrow-line"></span> PROJECTS</div>
      <h1>Choose a line</h1>
    </div>
    ${loading
      ? '<div class="empty-state">Loading lines…</div>'
      : lines.length === 0
        ? '<div class="empty-state">No line files found in the lines directory.</div>'
        : `<div class="line-grid">${lines.map(({ id, project }) => {
          const distance = project.stations[project.stations.length - 1].distance;
          const href = `/?line=${encodeURIComponent(id)}&view=infrastructure`;
          return `
            <article class="line-card">
              <h2>${escapeHtml(project.name)}</h2>
              <div class="line-meta">
                <span>${project.stations.length} STATIONS</span>
                <span>${formatNumber(distance)} KM</span>
              </div>
              <a class="button button-primary" href="${href}" data-nav>Open line</a>
            </article>
          `;
        }).join('')}</div>`}
  </main>
`;

/** @param {Project} project @returns {string} */
const renderInfrastructurePanel = (project) => {
  const stats = calculateInfrastructureStats(project.stations);
  const canDelete = project.stations.length > 2;

  const rowsMarkup = project.stations.map((station, index) => {
    const isFirst = index === 0;
    const isLast = index === project.stations.length - 1;
    const nextStation = project.stations[index + 1];
    const sectionLength = isLast ? 0 : Math.max(0, nextStation.distance - station.distance);
    const sectionName = isLast ? '' : `${station.name} — ${nextStation.name}`;
    const sectionTracks = station.sectionTracks ?? 2;
    return `
      <div class="station-row" data-station-id="${escapeHtml(station.id)}">
        <span class="order-number">${String(index + 1).padStart(2, '0')}</span>
        <input
          class="station-name-input"
          data-station-field="name"
          value="${escapeHtml(station.name)}"
          aria-label="Station ${index + 1} name"
        />
        <div class="field-with-unit">
          ${isFirst
            ? '<span class="field-unit">—</span>'
            : `<input
                class="inline-input"
                data-station-field="distance"
                type="number"
                min="0"
                step="0.1"
                value="${station.distance}"
                aria-label="${escapeHtml(station.name)} distance"
              /><span class="field-unit">KM</span>`}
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
            aria-label="${escapeHtml(station.name)} number of platforms"
          />
          <span class="field-unit">PLATFORMS</span>
        </div>
        <button
          class="delete-button"
          data-action="delete-station"
          aria-label="Delete ${escapeHtml(station.name)}"
          ${canDelete ? '' : 'disabled'}
        >×</button>
      </div>
      ${isLast ? '' : `
        <div class="section-row" data-station-id="${escapeHtml(station.id)}">
          <div class="section-details">
            <span class="section-name">${escapeHtml(sectionName)}</span>
            <div class="section-metrics">
              <span class="section-metric">
                <span class="metric-label">LENGTH</span>
                <strong>${formatNumber(sectionLength)}</strong>
                <span class="field-unit">KM</span>
              </span>
              <span class="section-metric">
                <span class="metric-label">TRACKS</span>
                <input
                  class="inline-input tracks-input"
                  data-station-field="sectionTracks"
                  type="number"
                  min="${MIN_TRACKS}"
                  max="${MAX_TRACKS}"
                  step="1"
                  value="${sectionTracks}"
                  aria-label="${escapeHtml(sectionName)} number of tracks"
                />
              </span>
              <span class="section-metric">
                <span class="metric-label">SPEED</span>
                <input
                  class="inline-input speed-input"
                  data-station-field="speed"
                  type="number"
                  min="1"
                  step="5"
                  value="${station.speed}"
                  aria-label="${escapeHtml(sectionName)} speed"
                />
                <span class="field-unit">KM/H</span>
              </span>
            </div>
          </div>
        </div>
      `}
    `;
  }).join('');

  return `
    <section class="view-panel">
      <div class="section-intro">
        <div>
          <h2>Line infrastructure</h2>
        </div>
        <div class="section-actions">
          <button class="button button-secondary" data-action="add-station"><span>＋</span> Add station</button>
        </div>
      </div>
      <div class="stats-row">
        <div class="stat-card">
          <span class="stat-label">TOTAL DISTANCE</span>
          <span class="stat-value">${formatNumber(stats.totalDistance)} <small class="field-unit">KM</small></span>
        </div>
        <div class="stat-card">
          <span class="stat-label">SECTIONS</span>
          <span class="stat-value">${stats.sectionCount} <small class="field-unit">SECTIONS</small></span>
        </div>
        <div class="stat-card">
          <span class="stat-label">HIGHEST LINE SPEED</span>
          <span class="stat-value stat-accent">${stats.maxSpeed} <small class="field-unit">KM/H</small></span>
        </div>
      </div>
      <div class="table-card infrastructure-card">
        <div class="table-header infrastructure-grid">
          <span>ORDER</span><span>ROUTE</span><span>KM FROM ORIGIN</span><span>PLATFORMS</span><span></span>
        </div>
        <div>${rowsMarkup}</div>
      </div>
    </section>
  `;
};

/** @param {Project} project @param {string | null} selectedTrainGroupId @returns {string} */
const renderTimetablePanel = (project, selectedTrainGroupId) => {
  const trainCards = [...project.trainGroups].sort((left, right) => (
    left.id.localeCompare(right.id, undefined, { numeric: true })
  )).map((train) => {
    const route = getTrainRoute(project.stations, train);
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

  const activeTrain = project.trainGroups.find((train) => train.id === selectedTrainGroupId);

  const editorMarkup = !activeTrain
    ? '<div class="empty-state">No train groups scheduled on this line.</div>'
    : (() => {
      const rows = projectTimetableRows(project.stations, activeTrain);
      const summary = calculateTimetableSummary(rows);
      const directedStations = getTrainStations(project.stations, activeTrain.direction);
      const originIndex = directedStations.findIndex((station) => station.id === activeTrain.originStationId);
      const terminusIndex = directedStations.findIndex((station) => station.id === activeTrain.terminusStationId);
      const originOptions = directedStations.slice(0, terminusIndex).map((station) => `
        <option value="${escapeHtml(station.id)}" ${station.id === activeTrain.originStationId ? 'selected' : ''}>
          ${escapeHtml(station.name)}
        </option>
      `).join('');
      const terminusOptions = directedStations.slice(originIndex + 1).map((station) => `
        <option value="${escapeHtml(station.id)}" ${station.id === activeTrain.terminusStationId ? 'selected' : ''}>
          ${escapeHtml(station.name)}
        </option>
      `).join('');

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
          <div class="timetable-row" data-row-index="${index}" data-station-id="${escapeHtml(station.id)}">
            <div class="station-name">${escapeHtml(station.name)}</div>
            <div class="time-stack">
              <span class="time-cell"><strong>${isFirst ? '—' : row.arrival}</strong></span>
              <span class="time-cell"><strong class="${isFirst ? 'teal' : ''}">${isLast ? '—' : departure}</strong></span>
            </div>
            <div class="field-with-unit dwell-field">
              ${isFirst || isLast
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
                <span class="run-value" title="Calculated running time including section stops">${next.calculatedRun}</span><span class="field-unit">min</span><span class="run-actual">(${formatSeconds(next.calculatedRunSeconds)})</span>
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
            <label class="train-route-field">
              <span>ORIGIN</span>
              <select data-train-field="originStationId" aria-label="Train origin">
                ${originOptions}
              </select>
            </label>
            <label class="train-route-field">
              <span>TERMINUS</span>
              <select data-train-field="terminusStationId" aria-label="Train terminus">
                ${terminusOptions}
              </select>
            </label>
            <button class="button button-secondary" data-action="reverse-train">⇄ Reverse direction</button>
          </div>
        </div>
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
      ${project.trainGroups.length > 0 ? `<div class="train-list">${trainCards}</div>` : ''}
      ${editorMarkup}
    </section>
  `;
};

/** @param {{ groupDialogError: string }} state @returns {string} */
const renderTrainGroupDialog = (state) => {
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

/** @param {Project} project @returns {string} */
const renderGraphPanel = (project) => {
  const legendMarkup = `
    <span class="legend-stations"><span class="legend-dot"></span>Stations</span>
  `;

  const hasTrains = project.trainGroups.length > 0;

  return `
    <section class="view-panel">
      <div class="section-intro graph-intro">
        <div>
          <h2>Train graph</h2>
        </div>
        <div class="graph-actions">
          <div class="legend">${legendMarkup}</div>
          ${hasTrains ? '<button class="button button-secondary" data-action="download-svg"><span>↓</span> Download SVG</button>' : ''}
        </div>
      </div>
      ${hasTrains
        ? `
          <div class="graph-card">
            <div class="chart-wrap">
              <svg id="train-chart" role="img" aria-label="Train time-distance graph"></svg>
            </div>
          </div>
        `
        : '<div class="empty-state">Add at least one train group to render the time–distance graph.</div>'}
    </section>
  `;
};

/** @param {WorkspaceViewState} state @returns {string} */
const renderWorkspace = (state) => {
  const { lineId, view, project, selectedTrainGroupId, saveStatus, saveError, toast } = state;
  const totalDistance = project.stations[project.stations.length - 1].distance;

  const navMarkup = WORKSPACE_VIEWS.map((item) => {
    const href = `/?line=${encodeURIComponent(lineId)}&view=${item.id}`;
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
    ? renderInfrastructurePanel(project)
    : view === 'timetable'
      ? renderTimetablePanel(project, selectedTrainGroupId)
      : renderGraphPanel(project);

  return `
    <div class="app-shell${view === 'graph' ? ' graph-view' : ''}">
      <aside class="sidebar">
        <div class="brand">
          <a class="brand-mark" href="/" aria-label="Go to projects" title="Projects" data-nav>
            <span></span><span></span><span></span>
          </a>
        </div>
        <nav class="main-nav" aria-label="Workspace">${navMarkup}</nav>
      </aside>
      <main class="main-content">
        <header class="topbar">
          <div class="breadcrumb">
            <a href="/" data-nav>Projects</a>
            <b>/</b>
            <strong>${escapeHtml(project.name)}</strong>
            <span class="topbar-meta">${project.stations.length} stations · ${formatNumber(totalDistance)} km</span>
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
      ${state.groupDialogOpen ? renderTrainGroupDialog(state) : ''}
    </div>
  `;
};

/** @param {AppState} state @returns {string} */
export const renderApp = (state) => {
  if (state.page === 'error') return renderErrorView(state.error);
  if (state.page === 'picker') return renderLinePicker(state.lines, state.loading);
  const { project } = state;
  if (state.loading || !project) return '<main class="line-picker"><div class="empty-state">Loading line…</div></main>';
  return renderWorkspace({ ...state, project });
};