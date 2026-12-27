import { fetchNetwork, saveNetwork } from './api.js';
import {
  addSection,
  addStation,
  addStationWithSection,
  addTrainGroup,
  deleteSection,
  deleteStation,
  deleteTrainGroup,
  expandTrainGroups,
  findRouteBetweenStations,
  getPathGeometry,
  getRouteContinuations,
  reverseTrain,
  trimRoute,
  updateSection,
  updateStation,
  updateTrainGroup,
  updateTrainRoute,
  updateTimetableRow,
  updateTrainDeparture,
} from './domain.js';
import { patchRoot } from './dom.js';
import { createId, formatTime, parseTime, slugify } from './utils.js';
import { renderApp } from './view.js';
import { buildTrainGraph } from './graph.js';
import { buildNetworkMap } from './networkMap.js';
import { MAX_GROUP_INTERVAL_MINUTES, MAX_GROUP_SERVICES } from './constants.js';
import {
  isNonEmptyString,
  isValidGroupName,
  isValidIntervalMinutes,
  isValidServiceCount,
  isValidTracks,
  normalizeLineNumbers,
} from './validation.js';

/** @typedef {import('./types.js').AppState} AppState */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').PathLeg} PathLeg */
/** @typedef {import('./types.js').SectionPatch} SectionPatch */
/** @typedef {import('./types.js').StationDialogDraft} StationDialogDraft */
/** @typedef {import('./types.js').StationPatch} StationPatch */
/** @typedef {import('./types.js').TimetableRowPatch} TimetableRowPatch */
/** @typedef {import('./types.js').TrainGroupPatch} TrainGroupPatch */
/** @typedef {import('./types.js').WorkspaceState} WorkspaceState */
/** @typedef {'infrastructure' | 'timetable' | 'graph' | 'map'} WorkspaceView */

/**
 * @typedef {{ page: 'workspace', view: WorkspaceView }
 *   | { page: 'error', error: string }} Route
 */

const SAVE_DEBOUNCE_MS = 260;
const DEFAULT_STATION_TRACKS = 2;

/** @param {string | null} value @returns {value is WorkspaceView} */
const isWorkspaceView = (value) => (
  value === 'infrastructure'
  || value === 'timetable'
  || value === 'graph'
  || value === 'map'
);

/** @returns {string | null} */
const promptNewLineNumber = () => {
  const raw = window.prompt('New line number');
  if (raw === null) return null;
  const [line] = normalizeLineNumbers([raw]);
  return line ?? null;
};

/** @param {string} search @returns {Route} */
const parseRoute = (search) => {
  const params = new URLSearchParams(search);
  const view = params.get('view') ?? 'infrastructure';
  if (!isWorkspaceView(view)) {
    return {
      page: 'error',
      error: `Invalid view "${String(view)}". Expected infrastructure, timetable, graph, or map.`,
    };
  }
  return { page: 'workspace', view };
};

/** @param {unknown} error @returns {string} */
const errorMessage = (error) => (
  error instanceof Error ? error.message : String(error)
);

/**
 * @param {WorkspaceView} view
 * @returns {WorkspaceState}
 */
const createEmptyWorkspaceState = (view) => ({
  page: 'workspace',
  view,
  network: null,
  selectedTrainGroupId: null,
  loading: true,
  saveStatus: 'Saved',
  saveError: false,
  toast: null,
  groupDialogOpen: false,
  groupDialogError: '',
  groupDialogRoute: null,
  stationDialogOpen: false,
  stationDialogStep: 'station',
  stationDialogError: '',
  stationDialogDraft: null,
  sectionDialogOpen: false,
  sectionDialogError: '',
});

/**
 * @param {Network} network
 * @returns {import('./types.js').TrainGroup[]}
 */
const getSortedTrainGroups = (network) => [...network.trainGroups].sort((left, right) => (
  left.id.localeCompare(right.id, undefined, { numeric: true })
));

/**
 * @param {Network} network
 * @param {string | null} selectedTrainGroupId
 * @returns {import('./types.js').TrainGroup | null}
 */
const getActiveGraphTrainGroup = (network, selectedTrainGroupId) => {
  const groups = getSortedTrainGroups(network);
  if (groups.length === 0) return null;
  return groups.find((group) => group.id === selectedTrainGroupId) ?? groups[0];
};

/**
 * @param {Blob} blob
 * @param {string} filename
 */
const downloadBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
};

/**
 * @param {EventTarget | null} target
 * @returns {Element | null}
 */
const asElement = (target) => (target instanceof Element ? target : null);

/** @param {HTMLElement} root */
const createApp = (root) => {
  /** @type {AppState} */
  let state = createEmptyWorkspaceState('infrastructure');
  /** @type {number | null} */
  let saveTimer = null;
  /** @type {number | null} */
  let toastTimer = null;
  let toastId = 0;
  let networkRevision = 0;
  let saveInProgress = false;
  let saveRequested = false;
  /** @type {ResizeObserver | null} */
  let graphResizeObserver = null;
  /** @type {Element | null} */
  let graphObservedWrap = null;
  /** @type {{ svg: SVGSVGElement, network: Network, referenceGroupId: string, height: number } | null} */
  let renderedGraph = null;
  /** @type {{ svg: SVGSVGElement, network: Network } | null} */
  let renderedMap = null;
  const syncChannel = typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel('railgraph-network-sync');

  const updateGraphSvg = () => {
    const current = state;
    if (
      current.page !== 'workspace'
      || current.view !== 'graph'
      || !current.network
    ) return;
    const activeGroup = getActiveGraphTrainGroup(
      current.network,
      current.selectedTrainGroupId,
    );
    if (!activeGroup) return;
    const wrap = root.querySelector('.chart-wrap');
    const svg = root.querySelector('#train-chart');
    if (!(wrap instanceof HTMLElement) || !(svg instanceof SVGSVGElement)) return;

    const services = expandTrainGroups(current.network.trainGroups);
    if (services.length === 0) return;

    const styles = window.getComputedStyle(wrap);
    const verticalPadding = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
    const height = Math.max(240, Math.floor(wrap.clientHeight - verticalPadding));

    if (
      renderedGraph
      && renderedGraph.svg === svg
      && renderedGraph.network === current.network
      && renderedGraph.referenceGroupId === activeGroup.id
      && renderedGraph.height === height
    ) {
      return;
    }

    const graph = buildTrainGraph(current.network, activeGroup.route, services, { height });
    svg.setAttribute('width', String(graph.width));
    svg.setAttribute('height', String(graph.height));
    svg.setAttribute('viewBox', graph.viewBox);
    svg.innerHTML = graph.markup;
    renderedGraph = {
      svg,
      network: current.network,
      referenceGroupId: activeGroup.id,
      height,
    };
  };

  const observeGraphHeight = () => {
    const wrap = state.page === 'workspace' && state.view === 'graph'
      ? root.querySelector('.chart-wrap')
      : null;

    if (graphObservedWrap === wrap && (wrap === null || graphResizeObserver)) {
      updateGraphSvg();
      return;
    }

    graphResizeObserver?.disconnect();
    graphResizeObserver = null;
    graphObservedWrap = wrap;

    if (!(wrap instanceof HTMLElement)) {
      updateGraphSvg();
      return;
    }

    graphResizeObserver = new ResizeObserver(updateGraphSvg);
    graphResizeObserver.observe(wrap);
    updateGraphSvg();
  };

  const updateMapSvg = () => {
    const current = state;
    if (
      current.page !== 'workspace'
      || current.view !== 'map'
      || !current.network
    ) return;
    const svg = root.querySelector('#network-map');
    if (!(svg instanceof SVGSVGElement)) return;
    if (
      renderedMap
      && renderedMap.svg === svg
      && renderedMap.network === current.network
      && svg.childNodes.length > 0
    ) {
      return;
    }

    const map = buildNetworkMap(current.network);
    svg.setAttribute('width', String(map.width));
    svg.setAttribute('height', String(map.height));
    svg.setAttribute('viewBox', map.viewBox);
    svg.innerHTML = map.markup;
    renderedMap = { svg, network: current.network };
  };

  const renderState = () => {
    patchRoot(root, renderApp(state));
    observeGraphHeight();
    updateMapSvg();
  };

  /**
   * @param {AppState | ((current: AppState) => AppState)} updater
   */
  const setState = (updater) => {
    state = typeof updater === 'function' ? updater(state) : updater;
    renderState();
  };

  /** @param {string} message */
  const showErrorToast = (message) => {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    const id = ++toastId;
    setState((current) => ({ ...current, toast: { id, message } }));
    toastTimer = window.setTimeout(() => {
      setState((current) => (
        current.page !== 'error' && current.toast?.id === id
          ? { ...current, toast: null }
          : current
      ));
    }, 4000);
  };

  /**
   * @param {string} saveStatus
   * @param {boolean} saveError
   */
  const setWorkspaceSaveState = (saveStatus, saveError) => {
    setState((current) => (
      current.page === 'workspace'
        ? { ...current, saveStatus, saveError }
        : current
    ));
  };

  const persistNow = async () => {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    if (state.page !== 'workspace' || !state.network) return;
    if (saveInProgress) {
      saveRequested = true;
      return;
    }

    saveInProgress = true;
    let failed = false;
    try {
      do {
        saveRequested = false;
        if (state.page !== 'workspace' || !state.network) break;

        const network = state.network;
        const revision = networkRevision;
        setWorkspaceSaveState('Saving…', false);

        try {
          await saveNetwork(network);
        } catch (error) {
          setWorkspaceSaveState('Save failed', true);
          showErrorToast(`Save failed: ${errorMessage(error)}`);
          failed = true;
          saveRequested = false;
          break;
        }

        if (state.page === 'workspace') {
          if (networkRevision !== revision) {
            saveRequested = true;
          } else {
            setWorkspaceSaveState('Saved', false);
          }
        }
      } while (saveRequested);
    } finally {
      saveInProgress = false;
      if (saveRequested && !failed) void persistNow();
    }
  };

  const scheduleSave = () => {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    setState((current) => (
      current.page === 'workspace'
        ? { ...current, saveStatus: 'Saving…', saveError: false }
        : current
    ));
    saveTimer = window.setTimeout(() => {
      void persistNow();
    }, SAVE_DEBOUNCE_MS);
  };

  /**
   * Apply a domain mutation and render the result. Returns false when the
   * domain rejected the change so callers can restore the edited control.
   * @param {(network: Network) => Network} transform
   * @param {(network: Network) => void} [postUpdate]
   * @returns {boolean}
   */
  const updateNetwork = (transform, postUpdate) => {
    const current = state;
    if (current.page !== 'workspace' || !current.network) return false;
    const nextNetwork = transform(current.network);
    if (nextNetwork === current.network) {
      renderState();
      return false;
    }

    const nextSelectedTrainGroupId = current.selectedTrainGroupId
      && nextNetwork.trainGroups.some((group) => group.id === current.selectedTrainGroupId)
      ? current.selectedTrainGroupId
      : nextNetwork.trainGroups[0]?.id ?? null;

    networkRevision += 1;
    setState((latest) => (
      latest.page === 'workspace'
        ? {
          ...latest,
          network: nextNetwork,
          selectedTrainGroupId: nextSelectedTrainGroupId,
        }
        : latest
    ));

    syncChannel?.postMessage({ network: nextNetwork });
    postUpdate?.(nextNetwork);
    scheduleSave();
    return true;
  };

  /** @param {string} search */
  const loadRoute = async (search) => {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    const route = parseRoute(search);

    if (route.page === 'error') {
      setState(route);
      return;
    }

    if (state.page === 'workspace' && state.network) {
      setState((current) => (
        current.page === 'workspace' ? { ...current, view: route.view } : current
      ));
      return;
    }

    setState(createEmptyWorkspaceState(route.view));

    try {
      const network = await fetchNetwork();
      networkRevision += 1;
      setState({
        ...createEmptyWorkspaceState(route.view),
        network,
        loading: false,
        selectedTrainGroupId: network.trainGroups[0]?.id ?? null,
      });
    } catch (error) {
      setState({ page: 'error', error: errorMessage(error) });
    }
  };

  /** @param {string} href */
  const navigate = (href) => {
    const url = new URL(href, window.location.origin);
    window.history.pushState(null, '', `${url.pathname}${url.search}`);
    void loadRoute(url.search);
  };

  /** @param {MouseEvent} event */
  const handleClick = (event) => {
    const target = asElement(event.target);
    if (!target) return;

    const navLink = target.closest('a[data-nav]');
    if (navLink) {
      event.preventDefault();
      navigate(navLink.getAttribute('href') ?? '/');
      return;
    }

    const actionEl = target.closest('[data-action]');
    if (!(actionEl instanceof HTMLElement)) return;

    const current = state;
    if (current.page !== 'workspace' || !current.network) return;
    const { action } = actionEl.dataset;
    const network = current.network;
    const selectedTrainGroupId = current.selectedTrainGroupId;

    if (action === 'add-station') {
      setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            stationDialogOpen: true,
            stationDialogStep: 'station',
            stationDialogError: '',
            stationDialogDraft: null,
          }
          : latest
      ));
      requestAnimationFrame(() => {
        const input = root.querySelector('#station-name');
        if (input instanceof HTMLInputElement) input.focus();
      });
      return;
    }

    if (action === 'close-station-dialog') {
      setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            stationDialogOpen: false,
            stationDialogStep: 'station',
            stationDialogError: '',
            stationDialogDraft: null,
          }
          : latest
      ));
      return;
    }

    if (action === 'station-dialog-back') {
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, stationDialogStep: 'station', stationDialogError: '' }
          : latest
      ));
      return;
    }

    if (action === 'open-section-dialog') {
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, sectionDialogOpen: true, sectionDialogError: '' }
          : latest
      ));
      return;
    }

    if (action === 'close-section-dialog') {
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, sectionDialogOpen: false, sectionDialogError: '' }
          : latest
      ));
      return;
    }

    if (action === 'remove-station-line') {
      const stationRow = actionEl.closest('[data-station-id]');
      const line = actionEl.dataset.line;
      if (!(stationRow instanceof HTMLElement) || !line) return;
      const stationId = stationRow.dataset.stationId;
      const station = network.stations.find((item) => item.id === stationId);
      if (!stationId || !station) return;
      const nextLines = (station.lines ?? []).filter((item) => item !== line);
      updateNetwork((latestNetwork) => updateStation(
        latestNetwork,
        stationId,
        { lines: nextLines },
      ));
      return;
    }

    if (action === 'remove-dialog-line') {
      const line = actionEl.dataset.line;
      if (!line) return;
      setState((latest) => {
        if (latest.page !== 'workspace') return latest;
        const draft = latest.stationDialogDraft
          ?? { name: '', tracks: DEFAULT_STATION_TRACKS, lines: [] };
        return {
          ...latest,
          stationDialogDraft: {
            ...draft,
            lines: (draft.lines ?? []).filter((item) => item !== line),
          },
          stationDialogError: '',
        };
      });
      return;
    }

    if (action === 'delete-station') {
      const stationRow = actionEl.closest('[data-station-id]');
      if (!(stationRow instanceof HTMLElement)) return;
      const stationId = stationRow.dataset.stationId;
      if (!stationId) return;
      const station = network.stations.find((item) => item.id === stationId);
      if (!station) return;
      const attachedSectionIds = new Set(
        network.sections
          .filter((section) => (
            section.fromStationId === stationId || section.toStationId === stationId
          ))
          .map((section) => section.id),
      );
      const affectedGroups = network.trainGroups.filter((group) => (
        group.route.some((leg) => attachedSectionIds.has(leg.sectionId))
      )).length;
      const detail = affectedGroups > 0
        ? ` It also removes ${attachedSectionIds.size} connected section(s) and ${affectedGroups} train group(s).`
        : '';
      if (!window.confirm(`Delete station "${station.name}"?${detail}`)) return;
      updateNetwork((latestNetwork) => deleteStation(latestNetwork, stationId));
      return;
    }

    if (action === 'delete-section') {
      const sectionRow = actionEl.closest('[data-section-id]');
      if (!(sectionRow instanceof HTMLElement)) return;
      const sectionId = sectionRow.dataset.sectionId;
      if (!sectionId) return;
      const section = network.sections.find((item) => item.id === sectionId);
      if (!section) return;
      const affectedGroups = network.trainGroups.filter((group) => (
        group.route.some((leg) => leg.sectionId === sectionId)
      )).length;
      if (affectedGroups > 0) {
        const confirmed = window.confirm(
          `Delete this section? It is used by ${affectedGroups} train group(s), which will also be removed.`,
        );
        if (!confirmed) return;
      }
      updateNetwork((latestNetwork) => deleteSection(latestNetwork, sectionId));
      return;
    }

    if (action === 'add-train') {
      const activeGroup = network.trainGroups.find((group) => group.id === selectedTrainGroupId)
        ?? network.trainGroups[0];
      const initialRoute = activeGroup
        ? activeGroup.route.map((leg) => ({ ...leg }))
        : null;
      setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            groupDialogOpen: true,
            groupDialogError: '',
            groupDialogRoute: initialRoute,
          }
          : latest
      ));
      requestAnimationFrame(() => {
        const input = root.querySelector('#group-name');
        if (input instanceof HTMLInputElement) {
          input.focus();
          input.select();
        }
      });
      return;
    }

    if (action === 'extend-group-route') {
      const currentRoute = current.groupDialogRoute;
      if (!currentRoute) return;
      const end = actionEl.dataset.end === 'before' ? 'before' : 'after';
      const index = Number(actionEl.dataset.continuationIndex);
      if (!Number.isInteger(index)) return;
      const continuations = getRouteContinuations(network, currentRoute);
      const continuation = continuations[end][index];
      if (!continuation) return;
      /** @type {PathLeg[]} */
      const nextRoute = end === 'before'
        ? [...continuation.legs, ...currentRoute]
        : [...currentRoute, ...continuation.legs];
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, groupDialogRoute: nextRoute, groupDialogError: '' }
          : latest
      ));
      return;
    }

    if (action === 'select-train') {
      const trainCard = actionEl.closest('[data-train-id]');
      if (!(trainCard instanceof HTMLElement)) return;
      const trainId = trainCard.dataset.trainId;
      if (!trainId) return;
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, selectedTrainGroupId: trainId }
          : latest
      ));
      return;
    }

    if (action === 'close-group-dialog') {
      setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            groupDialogOpen: false,
            groupDialogError: '',
            groupDialogRoute: null,
          }
          : latest
      ));
      return;
    }

    if (action === 'delete-train') {
      const trainCard = actionEl.closest('[data-train-id]');
      if (!(trainCard instanceof HTMLElement)) return;
      const trainId = trainCard.dataset.trainId;
      const train = network.trainGroups.find((item) => item.id === trainId);
      if (!train || !window.confirm(`Delete group "${train.name}" and its ${train.serviceCount} services?`)) return;
      updateNetwork((latestNetwork) => deleteTrainGroup(latestNetwork, trainId ?? ''));
      return;
    }

    if (action === 'reverse-train') {
      if (!selectedTrainGroupId) return;
      updateNetwork((latestNetwork) => reverseTrain(latestNetwork, selectedTrainGroupId));
      return;
    }

    if (action === 'step-departure') {
      const step = Number(actionEl.dataset.step);
      const train = network.trainGroups.find((item) => item.id === selectedTrainGroupId);
      if (!train || !Number.isInteger(step)) return;
      const nextDeparture = formatTime(parseTime(train.timetable[0].arrival) + step);
      updateNetwork((latestNetwork) => updateTrainDeparture(latestNetwork, train.id, nextDeparture));
      return;
    }

    if (action === 'download-svg') {
      const svg = root.querySelector('#train-chart');
      if (!(svg instanceof SVGSVGElement)) return;
      const source = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([source], { type: 'image/svg+xml' });
      const activeGroup = getActiveGraphTrainGroup(network, selectedTrainGroupId);
      downloadBlob(blob, `${slugify(activeGroup?.name ?? network.name)}-graph.svg`);
    }
  };

  /** @param {Event} event */
  const handleChange = (event) => {
    const target = asElement(event.target);
    if (!target) return;
    const current = state;
    if (current.page !== 'workspace' || !current.network) return;
    const network = current.network;

    const draftSelect = target.closest('[data-route-draft-field]');
    if (draftSelect instanceof HTMLSelectElement) {
      const draftContainer = draftSelect.closest('.route-draft');
      const originSelect = draftContainer?.querySelector('[data-route-draft-field="originStationId"]');
      const terminusSelect = draftContainer?.querySelector('[data-route-draft-field="terminusStationId"]');
      const originStationId = originSelect instanceof HTMLSelectElement ? originSelect.value : '';
      const terminusStationId = terminusSelect instanceof HTMLSelectElement ? terminusSelect.value : '';
      if (!originStationId || !terminusStationId) return;
      const draftRoute = current.groupDialogRoute;
      const geometry = draftRoute ? getPathGeometry(network, draftRoute) : null;
      const trimmed = geometry && draftRoute
        ? trimRoute(network, draftRoute, originStationId, terminusStationId)
        : null;
      const nextRoute = trimmed ?? findRouteBetweenStations(
        network,
        originStationId,
        terminusStationId,
      );
      if (!nextRoute) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              groupDialogRoute: null,
              groupDialogError: 'No connected route exists between those stations.',
            }
            : latest
        ));
        return;
      }
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, groupDialogRoute: nextRoute, groupDialogError: '' }
          : latest
      ));
      return;
    }

    const graphSelect = target.closest('[data-graph-field]');
    if (graphSelect instanceof HTMLSelectElement) {
      if (graphSelect.dataset.graphField === 'trainGroupId') {
        setState((latest) => (
          latest.page === 'workspace'
            ? { ...latest, selectedTrainGroupId: graphSelect.value }
            : latest
        ));
      }
      return;
    }

    const stationLinePicker = target.closest('[data-line-picker-station]');
    if (stationLinePicker instanceof HTMLSelectElement) {
      const stationRow = stationLinePicker.closest('[data-station-id]');
      if (!(stationRow instanceof HTMLElement)) return;
      const stationId = stationRow.dataset.stationId;
      const station = network.stations.find((item) => item.id === stationId);
      if (!stationId || !station) return;
      const selected = stationLinePicker.value;
      const line = selected === '__new__' ? promptNewLineNumber() : selected;
      if (!line) {
        stationLinePicker.value = '';
        return;
      }
      const currentLines = station.lines ?? [];
      if (currentLines.includes(line)) {
        stationLinePicker.value = '';
        return;
      }
      stationLinePicker.value = '';
      updateNetwork((latestNetwork) => updateStation(
        latestNetwork,
        stationId,
        { lines: [...currentLines, line] },
      ));
      return;
    }

    const dialogLinePicker = target.closest('[data-line-picker-dialog]');
    if (dialogLinePicker instanceof HTMLSelectElement) {
      const selected = dialogLinePicker.value;
      const line = selected === '__new__' ? promptNewLineNumber() : selected;
      if (!line) {
        dialogLinePicker.value = '';
        return;
      }
      dialogLinePicker.value = '';
      setState((latest) => {
        if (latest.page !== 'workspace') return latest;
        const draft = latest.stationDialogDraft
          ?? { name: '', tracks: DEFAULT_STATION_TRACKS, lines: [] };
        return {
          ...latest,
          stationDialogDraft: {
            ...draft,
            lines: normalizeLineNumbers([...(draft.lines ?? []), line]),
          },
          stationDialogError: '',
        };
      });
      return;
    }

    const stationInput = target.closest('[data-station-field]');
    if (stationInput instanceof HTMLInputElement) {
      const stationRow = stationInput.closest('[data-station-id]');
      if (!(stationRow instanceof HTMLElement)) return;
      const stationId = stationRow.dataset.stationId;
      const field = stationInput.dataset.stationField;
      if (!stationId || !field) return;
      const value = field === 'name' ? stationInput.value : Number(stationInput.value);
      const changed = updateNetwork((latestNetwork) => updateStation(
        latestNetwork,
        stationId,
        /** @type {StationPatch} */ ({ [field]: value }),
      ));
      if (!changed) {
        const station = network.stations.find((item) => item.id === stationId);
        if (station) {
          stationInput.value = field === 'name' ? station.name : String(station.tracks);
        }
      }
      return;
    }

    const sectionInput = target.closest('[data-section-field]');
    if (sectionInput instanceof HTMLInputElement) {
      const sectionRow = sectionInput.closest('[data-section-id]');
      if (!(sectionRow instanceof HTMLElement)) return;
      const sectionId = sectionRow.dataset.sectionId;
      const field = sectionInput.dataset.sectionField;
      if (!sectionId || !field) return;
      const changed = updateNetwork((latestNetwork) => updateSection(
        latestNetwork,
        sectionId,
        /** @type {SectionPatch} */ ({ [field]: Number(sectionInput.value) }),
      ));
      if (!changed) {
        const section = network.sections.find((item) => item.id === sectionId);
        if (section) {
          const raw = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (section))[field];
          sectionInput.value = String(raw ?? '');
        }
      }
      return;
    }

    const trainInput = target.closest('[data-train-field]');
    if (trainInput instanceof HTMLInputElement || trainInput instanceof HTMLSelectElement) {
      const selectedId = current.selectedTrainGroupId;
      const activeTrain = network.trainGroups.find((item) => item.id === selectedId);
      if (!selectedId || !activeTrain) return;
      const field = trainInput.dataset.trainField;
      if (!field) return;

      if (field === 'name') {
        const changed = updateNetwork((latestNetwork) => updateTrainGroup(
          latestNetwork,
          selectedId,
          { name: trainInput.value },
        ));
        if (!changed) trainInput.value = activeTrain.name;
      } else if (field === 'originStationId' || field === 'terminusStationId') {
        const changed = updateNetwork((latestNetwork) => {
          const train = latestNetwork.trainGroups.find((item) => item.id === selectedId);
          if (!train) return latestNetwork;
          const originStationId = field === 'originStationId'
            ? trainInput.value
            : train.route[0].fromStationId;
          const terminusStationId = field === 'terminusStationId'
            ? trainInput.value
            : train.route[train.route.length - 1].toStationId;
          return updateTrainRoute(latestNetwork, train.id, originStationId, terminusStationId);
        });
        if (!changed) {
          trainInput.value = field === 'originStationId'
            ? activeTrain.route[0].fromStationId
            : activeTrain.route[activeTrain.route.length - 1].toStationId;
        }
      } else if (
        field === 'serviceCount'
        || field === 'intervalMinutes'
        || field === 'acceleration'
        || field === 'deceleration'
      ) {
        const changed = updateNetwork((latestNetwork) => updateTrainGroup(
          latestNetwork,
          selectedId,
          /** @type {TrainGroupPatch} */ ({ [field]: Number(trainInput.value) }),
        ));
        if (!changed) {
          const raw = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (activeTrain))[field];
          trainInput.value = String(raw ?? '');
        }
      } else if (field === 'departure') {
        try {
          updateNetwork((latestNetwork) => updateTrainDeparture(latestNetwork, selectedId, trainInput.value));
        } catch {
          trainInput.value = activeTrain.timetable[0].arrival;
        }
      }
      return;
    }

    const timetableInput = target.closest('[data-timetable-field]');
    if (timetableInput instanceof HTMLInputElement || timetableInput instanceof HTMLSelectElement) {
      const selectedId = current.selectedTrainGroupId;
      const activeTrain = network.trainGroups.find((item) => item.id === selectedId);
      if (!selectedId || !activeTrain) return;
      const rowEl = timetableInput.closest('[data-row-index]');
      if (!(rowEl instanceof HTMLElement)) return;
      const rowIndex = Number(rowEl.dataset.rowIndex);
      const field = timetableInput.dataset.timetableField;
      if (!field) return;
      const patch = field === 'stops'
        ? /** @type {TimetableRowPatch} */ ({ stops: timetableInput.value === 'true' })
        : /** @type {TimetableRowPatch} */ ({ [field]: Number(timetableInput.value) });
      const changed = updateNetwork((latestNetwork) => updateTimetableRow(
        latestNetwork,
        selectedId,
        rowIndex,
        patch,
      ));
      if (!changed) {
        const row = activeTrain.timetable[rowIndex];
        if (!row) return;
        if (field === 'stops') {
          timetableInput.value = String(row.stops !== false);
        } else {
          const raw = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (row))[field];
          timetableInput.value = String(raw ?? '');
        }
      }
    }
  };

  /** @param {SubmitEvent} event */
  const handleSubmit = (event) => {
    const target = asElement(event.target);
    const form = target?.closest('form[data-form]');
    if (!(form instanceof HTMLFormElement)) return;
    const formName = form.dataset.form;

    const current = state;
    if (current.page !== 'workspace' || !current.network) return;
    const network = current.network;

    if (formName === 'station-step-1') {
      event.preventDefault();
      const formData = new FormData(form);
      const name = String(formData.get('name') ?? '').trim();
      const rawTracks = Number(formData.get('tracks'));
      const tracks = Number.isFinite(rawTracks) ? rawTracks : DEFAULT_STATION_TRACKS;
      const lines = current.stationDialogDraft?.lines ?? [];
      /** @type {StationDialogDraft} */
      const draft = { name, tracks, lines };
      if (!isNonEmptyString(name) || !isValidTracks(tracks)) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              stationDialogStep: 'station',
              stationDialogDraft: draft,
              stationDialogError: 'Enter a station name and a track count from 1 to 4.',
            }
            : latest
        ));
        return;
      }
      if (network.stations.length === 0) {
        const stationId = createId('station');
        const changed = updateNetwork(
          (latestNetwork) => addStation(latestNetwork, {
            id: stationId,
            name,
            tracks,
            lines,
          }),
          () => setState((latest) => (
            latest.page === 'workspace'
              ? {
                ...latest,
                stationDialogOpen: false,
                stationDialogStep: 'station',
                stationDialogError: '',
                stationDialogDraft: null,
              }
              : latest
          )),
        );
        if (!changed) {
          setState((latest) => (
            latest.page === 'workspace'
              ? { ...latest, stationDialogError: 'Unable to add that station.' }
              : latest
          ));
        }
        return;
      }
      setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            stationDialogStep: 'connect',
            stationDialogDraft: draft,
            stationDialogError: '',
          }
          : latest
      ));
      return;
    }

    if (formName === 'station-connect') {
      event.preventDefault();
      const draft = current.stationDialogDraft;
      if (!draft) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              stationDialogStep: 'station',
              stationDialogError: 'Enter the new station details first.',
            }
            : latest
        ));
        return;
      }
      const formData = new FormData(form);
      const nextNetwork = addStationWithSection(network, {
        stationId: createId('station'),
        stationName: draft.name,
        stationTracks: draft.tracks,
        stationLines: draft.lines,
        sectionId: createId('section'),
        connectToStationId: String(formData.get('stationId') ?? ''),
        distanceKm: Number(formData.get('distanceKm')),
        speedKmh: Number(formData.get('speedKmh')),
        sectionTracks: Number(formData.get('sectionTracks')),
      });
      if (nextNetwork === network) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              stationDialogError: 'Choose an existing station and valid section values.',
            }
            : latest
        ));
        return;
      }
      updateNetwork(() => nextNetwork, () => {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              stationDialogOpen: false,
              stationDialogStep: 'station',
              stationDialogError: '',
              stationDialogDraft: null,
            }
            : latest
        ));
      });
      return;
    }

    if (formName === 'section-dialog') {
      event.preventDefault();
      const formData = new FormData(form);
      const nextNetwork = addSection(network, {
        id: createId('section'),
        fromStationId: String(formData.get('fromStationId') ?? ''),
        toStationId: String(formData.get('toStationId') ?? ''),
        distanceKm: Number(formData.get('distanceKm')),
        speedKmh: Number(formData.get('speedKmh')),
        tracks: Number(formData.get('tracks')),
      });
      if (nextNetwork === network) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              sectionDialogError: 'Choose two different unconnected stations and valid section values.',
            }
            : latest
        ));
        return;
      }
      updateNetwork(() => nextNetwork, () => {
        setState((latest) => (
          latest.page === 'workspace'
            ? { ...latest, sectionDialogOpen: false, sectionDialogError: '' }
            : latest
        ));
      });
      return;
    }

    if (formName !== 'train-group') return;
    event.preventDefault();
    const route = current.groupDialogRoute;
    if (!route || !getPathGeometry(network, route)) {
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, groupDialogError: 'Choose a valid route before creating the group.' }
          : latest
      ));
      return;
    }

    const formData = new FormData(form);
    const name = String(formData.get('name') ?? '').trim();
    const startTime = String(formData.get('startTime') ?? '');
    const serviceCount = Number(formData.get('serviceCount'));
    const intervalMinutes = Number(formData.get('intervalMinutes'));
    try {
      parseTime(startTime);
    } catch (error) {
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, groupDialogError: errorMessage(error) }
          : latest
      ));
      return;
    }
    if (!isValidGroupName(name) || !isValidServiceCount(serviceCount)
      || !isValidIntervalMinutes(intervalMinutes)) {
      setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            groupDialogError: `Enter a name, 1–${MAX_GROUP_SERVICES} services, and an interval from 1–${MAX_GROUP_INTERVAL_MINUTES} minutes.`,
          }
          : latest
      ));
      return;
    }

    const groupId = createId('group');
    updateNetwork(
      (latestNetwork) => addTrainGroup(latestNetwork, {
        id: groupId,
        name,
        startTime,
        serviceCount,
        intervalMinutes,
        route,
      }),
      () => setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            selectedTrainGroupId: groupId,
            groupDialogOpen: false,
            groupDialogError: '',
            groupDialogRoute: null,
          }
          : latest
      )),
    );
  };

  /** @param {KeyboardEvent} event */
  const handleKeydown = (event) => {
    if (event.key === 'Escape') {
      const current = state;
      if (current.page === 'workspace' && current.groupDialogOpen) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              groupDialogOpen: false,
              groupDialogError: '',
              groupDialogRoute: null,
            }
            : latest
        ));
        return;
      }
      if (current.page === 'workspace' && current.stationDialogOpen) {
        setState((latest) => (
          latest.page === 'workspace'
            ? {
              ...latest,
              stationDialogOpen: false,
              stationDialogStep: 'station',
              stationDialogError: '',
              stationDialogDraft: null,
            }
            : latest
        ));
        return;
      }
      if (current.page === 'workspace' && current.sectionDialogOpen) {
        setState((latest) => (
          latest.page === 'workspace'
            ? { ...latest, sectionDialogOpen: false, sectionDialogError: '' }
            : latest
        ));
        return;
      }
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void persistNow();
    }
  };

  root.addEventListener('click', handleClick);
  root.addEventListener('submit', handleSubmit);
  root.addEventListener('click', (event) => {
    const target = asElement(event.target);
    if (!(target instanceof Element) || !target.matches('.group-dialog-backdrop')) return;
    setState((latest) => {
      if (latest.page === 'workspace') {
        return {
          ...latest,
          groupDialogOpen: false,
          groupDialogError: '',
          groupDialogRoute: null,
          stationDialogOpen: false,
          stationDialogStep: 'station',
          stationDialogError: '',
          stationDialogDraft: null,
          sectionDialogOpen: false,
          sectionDialogError: '',
        };
      }
      return latest;
    });
  });
  root.addEventListener('change', handleChange);
  document.addEventListener('keydown', handleKeydown);
  window.addEventListener('popstate', () => {
    void loadRoute(window.location.search);
  });
  syncChannel?.addEventListener('message', (event) => {
    const data = /** @type {{ network?: Network } | null} */ (event.data);
    if (
      state.page !== 'workspace'
      || !state.network
      || !data
      || !data.network
    ) return;

    const network = data.network;
    networkRevision += 1;
    setState((latest) => {
      if (latest.page !== 'workspace') return latest;
      const selectedTrainGroupId = network.trainGroups.some(
        (group) => group.id === latest.selectedTrainGroupId,
      )
        ? latest.selectedTrainGroupId
        : network.trainGroups[0]?.id ?? null;
      return { ...latest, network, selectedTrainGroupId };
    });
  });

  void loadRoute(window.location.search);
};

const root = document.querySelector('#app');
if (!(root instanceof HTMLElement)) throw new Error('Missing #app root element');
createApp(root);
