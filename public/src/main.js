import {
  createNetwork,
  deleteNetwork,
  fetchNetwork,
  fetchNetworks,
  renameNetwork,
} from './api.js';
import {
  addSection,
  addStation,
  addStationWithSection,
  addTrainGroup,
  deleteLine,
  deleteSection,
  deleteStation,
  deleteTrainGroup,
  expandTrainGroups,
  findRouteBetweenStations,
  getPathGeometry,
  getRouteNextChoices,
  reverseTrain,
  setTrainRoute,
  updateSection,
  updateStation,
  updateTrainGroup,
  updateTimetableRow,
  updateTrainDeparture,
} from './domain.js';
import { patchRoot } from './dom.js';
import { createPersistence } from './persistence.js';
import { createId, formatTime, parseTime, slugify } from './utils.js';
import { renderApp } from './view.js';
import { buildTrainGraph } from './graph.js';
import { DEFAULT_MAP_MODE, MAP_MODES, buildNetworkMap } from './networkMap.js';
import { MAX_GROUP_INTERVAL_MINUTES, MAX_GROUP_SERVICES } from './constants.js';
import {
  isNonEmptyString,
  isValidGroupName,
  isValidIntervalMinutes,
  isValidServiceCount,
  isValidTracks,
  normalizeLineNumbers,
} from './validation.js';

/** @typedef {import('./types.js').AppDialog} AppDialog */
/** @typedef {import('./types.js').AppState} AppState */
/** @typedef {import('./types.js').HomeState} HomeState */
/** @typedef {import('./types.js').MapMode} MapMode */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').PathLeg} PathLeg */
/** @typedef {import('./types.js').SectionPatch} SectionPatch */
/** @typedef {import('./types.js').StationDialogDraft} StationDialogDraft */
/** @typedef {import('./types.js').StationPatch} StationPatch */
/** @typedef {import('./types.js').TimetableRowPatch} TimetableRowPatch */
/** @typedef {import('./types.js').TrainGroup} TrainGroup */
/** @typedef {import('./types.js').TrainGroupPatch} TrainGroupPatch */
/** @typedef {import('./types.js').WorkspaceState} WorkspaceState */
/** @typedef {'infrastructure' | 'timetable' | 'graph' | 'map'} WorkspaceView */

/**
 * @typedef {{ page: 'home' }
 *   | { page: 'workspace', networkSlug: string, view: WorkspaceView }
 *   | { page: 'error', error: string }} Route
 */

const DEFAULT_STATION_TRACKS = 2;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** @param {string | null} value @returns {value is WorkspaceView} */
const isWorkspaceView = (value) => (
  value === 'infrastructure'
  || value === 'timetable'
  || value === 'graph'
  || value === 'map'
);

/**
 * @param {string} pathname
 * @param {string} search
 * @returns {Route}
 */
const parseRoute = (pathname, search) => {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/') return { page: 'home' };

  let networkSlug;
  try {
    networkSlug = decodeURIComponent(normalizedPath.slice(1));
  } catch {
    networkSlug = '';
  }
  if (
    !normalizedPath.startsWith('/')
    || normalizedPath.indexOf('/', 1) !== -1
    || !SLUG_PATTERN.test(networkSlug)
  ) {
    return { page: 'error', error: `Invalid network address "${pathname}".` };
  }

  const params = new URLSearchParams(search);
  const view = params.get('view') ?? 'infrastructure';
  if (!isWorkspaceView(view)) {
    return {
      page: 'error',
      error: `Invalid view "${String(view)}". Expected infrastructure, timetable, graph, or map.`,
    };
  }
  return { page: 'workspace', networkSlug, view };
};

/** @param {unknown} error @returns {string} */
const errorMessage = (error) => (
  error instanceof Error ? error.message : String(error)
);

/** @returns {HomeState} */
const createEmptyHomeState = () => ({
  page: 'home',
  loading: true,
  pending: false,
  networks: [],
  error: '',
  dialog: null,
});

/**
 * @param {string} networkSlug
 * @param {WorkspaceView} view
 * @returns {WorkspaceState}
 */
const createEmptyWorkspaceState = (networkSlug, view) => ({
  page: 'workspace',
  networkSlug,
  view,
  network: null,
  selectedTrainGroupId: null,
  mapMode: DEFAULT_MAP_MODE,
  mapFocusLine: '',
  loading: true,
  saveStatus: 'Saved',
  saveError: false,
  toast: null,
  dialog: null,
  groupDialogOpen: false,
  groupDialogError: '',
  groupDialogRoute: null,
  groupDialogOriginStationId: '',
  groupDialogTerminusStationId: '',
  trainRouteDraftGroupId: null,
  trainRouteDraftRoute: [],
  trainRouteDraftOriginStationId: '',
  trainRouteDraftTerminusStationId: '',
  stationDialogOpen: false,
  stationDialogStep: 'station',
  stationDialogError: '',
  stationDialogDraft: null,
  sectionDialogOpen: false,
  sectionDialogError: '',
});

/** @param {WorkspaceState} state @returns {WorkspaceState} */
const closeGroupDialogState = (state) => ({
  ...state,
  groupDialogOpen: false,
  groupDialogError: '',
  groupDialogRoute: null,
  groupDialogOriginStationId: '',
  groupDialogTerminusStationId: '',
  trainRouteDraftGroupId: null,
  trainRouteDraftRoute: [],
  trainRouteDraftOriginStationId: '',
  trainRouteDraftTerminusStationId: '',
});

/** @param {WorkspaceState} state @returns {WorkspaceState} */
const closeStationDialogState = (state) => ({
  ...state,
  stationDialogOpen: false,
  stationDialogStep: 'station',
  stationDialogError: '',
  stationDialogDraft: null,
});

/** @param {WorkspaceState} state @returns {WorkspaceState} */
const closeSectionDialogState = (state) => ({
  ...state,
  sectionDialogOpen: false,
  sectionDialogError: '',
});

/** @param {WorkspaceState} state @returns {WorkspaceState} */
const closeAllDialogsState = (state) => (
  closeSectionDialogState(closeStationDialogState(closeGroupDialogState(state)))
);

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

/**
 * Update a route draft's endpoints without guessing a new path. Keeping a
 * station that lies on the current path trims to it; otherwise the draft is
 * cleared so the user can build the new path explicitly.
 * @param {Network} network
 * @param {PathLeg[]} route
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @param {'originStationId' | 'terminusStationId'} field
 * @param {string} value
 * @returns {{ originStationId: string, terminusStationId: string, route: PathLeg[] }}
 */
const changeRouteDraftEndpoint = (
  network,
  route,
  originStationId,
  terminusStationId,
  field,
  value,
) => {
  const geometry = route.length > 0 ? getPathGeometry(network, route) : null;
  if (field === 'originStationId') {
    const originIndex = geometry
      ? geometry.stations.findIndex((station) => station.id === value)
      : -1;
    return {
      originStationId: value,
      terminusStationId,
      route: value && originIndex >= 0 ? route.slice(originIndex) : [],
    };
  }
  let nextRoute = route;
  if (geometry && value) {
    const terminusIndex = geometry.stations.findIndex((station) => station.id === value);
    if (terminusIndex >= 0) nextRoute = route.slice(0, terminusIndex);
  }
  return {
    originStationId,
    terminusStationId: value,
    route: nextRoute,
  };
};

/**
 * @param {Network} network
 * @param {PathLeg[]} route
 * @param {string} originStationId
 * @param {string} terminusStationId
 * @param {string} stationId
 * @returns {PathLeg[] | null}
 */
const appendRouteChoice = (network, route, originStationId, terminusStationId, stationId) => {
  const choice = getRouteNextChoices(
    network,
    route,
    originStationId,
    terminusStationId,
  ).find((leg) => leg.toStationId === stationId);
  return choice ? [...route, choice] : null;
};

/**
 * @param {Network} network
 * @param {PathLeg[]} route
 * @param {number} stopIndex
 * @returns {PathLeg[] | null}
 */
const rebuildRouteAt = (network, route, stopIndex) => {
  if (!Number.isInteger(stopIndex) || stopIndex < 1) return null;
  const geometry = route.length > 0 ? getPathGeometry(network, route) : null;
  if (!geometry || stopIndex >= geometry.stations.length) return null;
  return route.slice(0, stopIndex);
};

/** @param {HTMLElement} root */
const createApp = (root) => {
  /** @type {AppState} */
  let state = createEmptyHomeState();
  let routeToken = 0;
  /** @type {number | null} */
  let toastTimer = null;
  let toastId = 0;
  /** @type {ResizeObserver | null} */
  let graphResizeObserver = null;
  /** @type {Element | null} */
  let graphObservedWrap = null;
  /** @type {{ svg: SVGSVGElement, network: Network, referenceGroupId: string, height: number } | null} */
  let renderedGraph = null;
  /** @type {{ svg: SVGSVGElement, network: Network, mode: MapMode, focusLine: string } | null} */
  let renderedMap = null;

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
      && renderedMap.mode === current.mapMode
      && renderedMap.focusLine === current.mapFocusLine
      && svg.childNodes.length > 0
    ) {
      return;
    }

    const map = buildNetworkMap(current.network, {
      mode: current.mapMode,
      focusLine: current.mapFocusLine,
    });
    svg.setAttribute('width', String(map.width));
    svg.setAttribute('height', String(map.height));
    svg.setAttribute('viewBox', map.viewBox);
    svg.innerHTML = map.markup;
    renderedMap = {
      svg,
      network: current.network,
      mode: current.mapMode,
      focusLine: current.mapFocusLine,
    };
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

  /** @param {(current: WorkspaceState) => WorkspaceState} updater */
  const setWorkspaceState = (updater) => {
    setState((latest) => (
      latest.page === 'workspace' ? updater(latest) : latest
    ));
  };

  /** @param {Partial<WorkspaceState>} patch */
  const patchWorkspaceState = (patch) => {
    setWorkspaceState((latest) => ({ ...latest, ...patch }));
  };

  /** @param {string} message */
  const showErrorToast = (message) => {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    const id = ++toastId;
    setState((current) => (
      current.page === 'workspace' ? { ...current, toast: { id, message } } : current
    ));
    toastTimer = window.setTimeout(() => {
      setState((current) => (
        current.page === 'workspace' && current.toast?.id === id
          ? { ...current, toast: null }
          : current
      ));
    }, 4000);
  };

  const persistence = createPersistence({
    getNetworkSlug: () => (state.page === 'workspace' ? state.networkSlug : null),
    getNetwork: () => (state.page === 'workspace' ? state.network : null),
    isWorkspace: () => state.page === 'workspace',
    onSaveStatus: (saveStatus, saveError) => {
      patchWorkspaceState({ saveStatus, saveError });
    },
    onSaveError: (error) => {
      showErrorToast(`Save failed: ${errorMessage(error)}`);
    },
    onRemoteNetwork: (network) => {
      setWorkspaceState((latest) => {
        const selectedTrainGroupId = network.trainGroups.some(
          (group) => group.id === latest.selectedTrainGroupId,
        )
          ? latest.selectedTrainGroupId
          : network.trainGroups[0]?.id ?? null;
        return {
          ...latest,
          network,
          selectedTrainGroupId,
          trainRouteDraftGroupId: null,
          trainRouteDraftRoute: [],
          trainRouteDraftOriginStationId: '',
          trainRouteDraftTerminusStationId: '',
        };
      });
    },
  });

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

    persistence.noteNetworkChanged();
    patchWorkspaceState({
      network: nextNetwork,
      selectedTrainGroupId: nextSelectedTrainGroupId,
    });

    persistence.broadcastNetwork(current.networkSlug, nextNetwork);
    postUpdate?.(nextNetwork);
    persistence.scheduleSave();
    return true;
  };

  /**
   * Return the editable route draft for a train group, falling back to its
   * committed route when no draft has been started for that group.
   * @param {WorkspaceState} current
   * @param {TrainGroup} train
   */
  const getTrainRouteDraft = (current, train) => (
    current.trainRouteDraftGroupId === train.id
      ? {
        route: current.trainRouteDraftRoute,
        originStationId: current.trainRouteDraftOriginStationId,
        terminusStationId: current.trainRouteDraftTerminusStationId,
      }
      : {
        route: train.route,
        originStationId: train.route[0]?.fromStationId ?? '',
        terminusStationId: train.route[train.route.length - 1]?.toStationId ?? '',
      }
  );

  const loadHome = async () => {
    routeToken += 1;
    const token = routeToken;
    setState(createEmptyHomeState());
    try {
      const networks = await fetchNetworks();
      if (token !== routeToken) return;
      setState({
        page: 'home',
        loading: false,
        pending: false,
        networks,
        error: '',
        dialog: null,
      });
    } catch (error) {
      if (token !== routeToken) return;
      setState({ page: 'error', error: errorMessage(error) });
    }
  };

  /** @param {string} pathname @param {string} search */
  const loadRoute = async (pathname, search) => {
    const route = parseRoute(pathname, search);
    const current = state;

    if (route.page === 'error') {
      persistence.cancelPendingSave();
      routeToken += 1;
      setState(route);
      return;
    }

    if (route.page === 'home') {
      if (current.page === 'workspace' && current.network) void persistence.persistNow();
      await loadHome();
      return;
    }

    if (
      current.page === 'workspace'
      && current.networkSlug === route.networkSlug
      && current.network
    ) {
      patchWorkspaceState({ view: route.view });
      return;
    }

    if (current.page === 'workspace' && current.network) void persistence.persistNow();
    routeToken += 1;
    const token = routeToken;
    setState(createEmptyWorkspaceState(route.networkSlug, route.view));

    try {
      const network = await fetchNetwork(route.networkSlug);
      if (token !== routeToken) return;
      persistence.noteNetworkChanged();
      setState({
        ...createEmptyWorkspaceState(route.networkSlug, route.view),
        network,
        loading: false,
        selectedTrainGroupId: network.trainGroups[0]?.id ?? null,
      });
    } catch (error) {
      if (token !== routeToken) return;
      setState({ page: 'error', error: errorMessage(error) });
    }
  };

  /** @param {string} href */
  const navigate = (href) => {
    const url = new URL(href, window.location.origin);
    window.history.pushState(null, '', `${url.pathname}${url.search}`);
    void loadRoute(url.pathname, url.search);
  };

  /**
   * @param {{ name: string, duplicateFrom?: string }} options
   */
  const createAndOpenNetwork = async (options) => {
    setState((latest) => (
      latest.page === 'home'
        ? { ...latest, pending: true, error: '' }
        : latest
    ));
    try {
      const summary = await createNetwork(options);
      if (state.page !== 'home') return;
      navigate(`/${encodeURIComponent(summary.slug)}`);
    } catch (error) {
      setState((latest) => (
        latest.page === 'home'
          ? { ...latest, pending: false, error: errorMessage(error) }
          : latest
      ));
    }
  };

  /** @param {() => Promise<unknown>} action */
  const runHomeAction = async (action) => {
    setState((latest) => (
      latest.page === 'home'
        ? { ...latest, pending: true, error: '' }
        : latest
    ));
    try {
      await action();
      if (state.page !== 'home') return;
      await loadHome();
    } catch (error) {
      setState((latest) => (
        latest.page === 'home'
          ? { ...latest, pending: false, error: errorMessage(error) }
          : latest
      ));
    }
  };

  /**
   * Focus the active app dialog's input, or its cancel button for confirms.
   * @param {boolean} [selectInput]
   */
  const focusAppDialog = (selectInput = true) => {
    requestAnimationFrame(() => {
      const input = root.querySelector('#app-dialog-input');
      if (input instanceof HTMLInputElement) {
        input.focus();
        if (selectInput) input.select();
        return;
      }
      const cancel = root.querySelector('.app-dialog .group-dialog-actions .button-secondary');
      if (cancel instanceof HTMLElement) cancel.focus();
    });
  };

  /** @param {AppDialog} dialog */
  const openAppDialog = (dialog) => {
    setState((latest) => (
      latest.page === 'error' ? latest : { ...latest, dialog }
    ));
    focusAppDialog();
  };

  /** @param {Partial<AppDialog>} patch */
  const updateAppDialog = (patch) => {
    setState((latest) => (
      latest.page === 'error' || !latest.dialog
        ? latest
        : { ...latest, dialog: { ...latest.dialog, ...patch } }
    ));
    focusAppDialog(false);
  };

  const closeAppDialog = () => {
    setState((latest) => (
      latest.page === 'error' || !latest.dialog ? latest : { ...latest, dialog: null }
    ));
  };

  /** @param {HTMLFormElement} form */
  const submitAppDialog = (form) => {
    const current = state;
    if (current.page === 'error' || !current.dialog) return;
    const { dialog } = current;
    const formData = new FormData(form);
    let value = '';
    if (dialog.kind === 'prompt') {
      const raw = String(formData.get('value') ?? '');
      const isLinePrompt = dialog.action === 'add-station-line'
        || dialog.action === 'add-dialog-line';
      value = isLinePrompt ? normalizeLineNumbers([raw])[0] ?? '' : raw.trim();
      if (!value) {
        updateAppDialog({
          value: raw,
          error: dialog.emptyError ?? 'Enter a value to continue.',
        });
        return;
      }
      if (isLinePrompt) {
        /** @type {string[]} */
        let assignedLines = [];
        if (current.page === 'workspace') {
          if (dialog.action === 'add-station-line') {
            const station = current.network?.stations.find((item) => item.id === dialog.targetId);
            assignedLines = station?.lines ?? [];
          } else {
            assignedLines = current.stationDialogDraft?.lines ?? [];
          }
        }
        if (assignedLines.includes(value)) {
          updateAppDialog({
            value: raw,
            error: `Line ${value} is already assigned.`,
          });
          return;
        }
      }
    }

    closeAppDialog();
    switch (dialog.action) {
      case 'new-network':
        void createAndOpenNetwork({ name: value });
        return;
      case 'duplicate-network': {
        if (!dialog.targetId) return;
        const sourceSlug = dialog.targetId;
        void runHomeAction(() => createNetwork({ name: value, duplicateFrom: sourceSlug }));
        return;
      }
      case 'rename-network': {
        if (!dialog.targetId || state.page !== 'home') return;
        const source = state.networks.find((network) => network.slug === dialog.targetId);
        if (!source || value === source.name) return;
        void runHomeAction(() => renameNetwork(source.slug, value));
        return;
      }
      case 'delete-network': {
        if (!dialog.targetId) return;
        const slug = dialog.targetId;
        void runHomeAction(() => deleteNetwork(slug));
        return;
      }
      case 'add-station-line': {
        if (!dialog.targetId || !value) return;
        const stationId = dialog.targetId;
        updateNetwork((latestNetwork) => {
          const station = latestNetwork.stations.find((item) => item.id === stationId);
          if (!station) return latestNetwork;
          const lines = station.lines ?? [];
          if (lines.includes(value)) return latestNetwork;
          return updateStation(latestNetwork, stationId, { lines: [...lines, value] });
        });
        return;
      }
      case 'add-dialog-line':
        if (!value) return;
        setWorkspaceState((latest) => {
          const draft = latest.stationDialogDraft
            ?? { name: '', tracks: DEFAULT_STATION_TRACKS, lines: [] };
          return {
            ...latest,
            stationDialogDraft: {
              ...draft,
              lines: normalizeLineNumbers([...(draft.lines ?? []), value]),
            },
            stationDialogError: '',
          };
        });
        return;
      case 'delete-line': {
        if (!dialog.targetId) return;
        const line = dialog.targetId;
        updateNetwork((latestNetwork) => deleteLine(latestNetwork, line));
        return;
      }
      case 'delete-station': {
        if (!dialog.targetId) return;
        const stationId = dialog.targetId;
        updateNetwork((latestNetwork) => deleteStation(latestNetwork, stationId));
        return;
      }
      case 'delete-section': {
        if (!dialog.targetId) return;
        const sectionId = dialog.targetId;
        updateNetwork((latestNetwork) => deleteSection(latestNetwork, sectionId));
        return;
      }
      case 'delete-train': {
        if (!dialog.targetId) return;
        const trainId = dialog.targetId;
        updateNetwork((latestNetwork) => deleteTrainGroup(latestNetwork, trainId));
        return;
      }
    }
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
    if (actionEl.dataset.action === 'close-app-dialog') {
      closeAppDialog();
      return;
    }
    if (current.page === 'home') {
      if (actionEl.dataset.action === 'new-network') {
        openAppDialog({
          kind: 'prompt',
          action: 'new-network',
          title: 'New network',
          message: 'Name the network to start building its railway.',
          label: 'NETWORK NAME',
          value: '',
          placeholder: 'e.g. Budapest suburban',
          emptyError: 'Enter a network name.',
          confirmLabel: 'Create network',
        });
        return;
      }
      if (actionEl.dataset.action === 'duplicate-network') {
        const slug = actionEl.dataset.networkSlug;
        const source = current.networks.find((network) => network.slug === slug);
        if (!source) return;
        openAppDialog({
          kind: 'prompt',
          action: 'duplicate-network',
          targetId: source.slug,
          title: 'Duplicate network',
          message: `Create a copy of "${source.name}".`,
          label: 'NEW NETWORK NAME',
          value: `${source.name} copy`,
          placeholder: 'Network name',
          emptyError: 'Enter a network name.',
          confirmLabel: 'Duplicate',
        });
        return;
      }
      if (actionEl.dataset.action === 'rename-network') {
        const slug = actionEl.dataset.networkSlug;
        const source = current.networks.find((network) => network.slug === slug);
        if (!source) return;
        openAppDialog({
          kind: 'prompt',
          action: 'rename-network',
          targetId: source.slug,
          title: 'Rename network',
          message: `Choose a new name for "${source.name}".`,
          label: 'NETWORK NAME',
          value: source.name,
          placeholder: 'Network name',
          emptyError: 'Enter a network name.',
          confirmLabel: 'Save name',
        });
        return;
      }
      if (actionEl.dataset.action === 'delete-network') {
        const slug = actionEl.dataset.networkSlug;
        const source = current.networks.find((network) => network.slug === slug);
        if (!source) return;
        openAppDialog({
          kind: 'confirm',
          action: 'delete-network',
          targetId: source.slug,
          title: 'Delete network?',
          message: `Delete "${source.name}"? This cannot be undone.`,
          confirmLabel: 'Delete network',
          danger: true,
        });
      }
      return;
    }
    if (current.page !== 'workspace' || !current.network) return;
    const { action } = actionEl.dataset;
    const network = current.network;
    const selectedTrainGroupId = current.selectedTrainGroupId;

    if (action === 'add-station') {
      patchWorkspaceState({
        stationDialogOpen: true,
        stationDialogStep: 'station',
        stationDialogError: '',
        stationDialogDraft: null,
      });
      requestAnimationFrame(() => {
        const input = root.querySelector('#station-name');
        if (input instanceof HTMLInputElement) input.focus();
      });
      return;
    }

    if (action === 'close-station-dialog') {
      setWorkspaceState(closeStationDialogState);
      return;
    }

    if (action === 'station-dialog-back') {
      patchWorkspaceState({ stationDialogStep: 'station', stationDialogError: '' });
      return;
    }

    if (action === 'open-section-dialog') {
      patchWorkspaceState({ sectionDialogOpen: true, sectionDialogError: '' });
      return;
    }

    if (action === 'close-section-dialog') {
      setWorkspaceState(closeSectionDialogState);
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
      setWorkspaceState((latest) => {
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

    if (action === 'delete-line') {
      const line = actionEl.dataset.line;
      if (!line) return;
      const removedStationIds = new Set();
      let sharedStationCount = 0;
      for (const station of network.stations) {
        const lines = station.lines ?? [];
        if (!lines.includes(line)) continue;
        if (lines.length <= 1) removedStationIds.add(station.id);
        else sharedStationCount += 1;
      }
      const removedSectionIds = new Set(
        network.sections
          .filter((section) => (
            removedStationIds.has(section.fromStationId)
            || removedStationIds.has(section.toStationId)
          ))
          .map((section) => section.id),
      );
      if (removedStationIds.size === 0 && sharedStationCount === 0
        && removedSectionIds.size === 0) return;
      const affectedGroups = network.trainGroups.filter((group) => (
        group.route.some((leg) => removedSectionIds.has(leg.sectionId))
      )).length;
      const actions = [];
      if (removedStationIds.size > 0) {
        actions.push(`remove ${removedStationIds.size} station(s) used only on this line`);
      }
      if (sharedStationCount > 0) {
        actions.push(`remove line ${line} from ${sharedStationCount} shared station(s)`);
      }
      if (removedSectionIds.size > 0) {
        actions.push(`remove ${removedSectionIds.size} connected section(s)`);
      }
      const summary = actions.length > 1
        ? `${actions.slice(0, -1).join(', ')} and ${actions[actions.length - 1]}`
        : actions[0];
      const trainDetail = affectedGroups > 0
        ? ` ${affectedGroups} train group(s) using removed sections will have their routes shortened, or be removed if no route remains.`
        : '';
      openAppDialog({
        kind: 'confirm',
        action: 'delete-line',
        targetId: line,
        title: `Delete line ${line}?`,
        message: `Delete line ${line}? This will ${summary}.${trainDetail}`,
        confirmLabel: `Delete line ${line}`,
        danger: true,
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
        ? ` It also removes ${attachedSectionIds.size} connected section(s). ${affectedGroups} train group(s) using them will have their routes shortened, or be removed if no route remains.`
        : (attachedSectionIds.size > 0
          ? ` It also removes ${attachedSectionIds.size} connected section(s).`
          : '');
      openAppDialog({
        kind: 'confirm',
        action: 'delete-station',
        targetId: stationId,
        title: 'Delete station?',
        message: `Delete "${station.name}"?${detail}`,
        confirmLabel: 'Delete station',
        danger: true,
      });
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
        const stationById = new Map(network.stations.map((item) => [item.id, item]));
        const fromName = stationById.get(section.fromStationId)?.name ?? section.fromStationId;
        const toName = stationById.get(section.toStationId)?.name ?? section.toStationId;
        openAppDialog({
          kind: 'confirm',
          action: 'delete-section',
          targetId: sectionId,
          title: 'Delete section?',
          message: `Delete the section "${fromName} — ${toName}"? ${affectedGroups} train group(s) use it; their routes will be shortened to the remaining connected section(s), and any with no route left will be removed.`,
          confirmLabel: 'Delete section',
          danger: true,
        });
        return;
      }
      updateNetwork((latestNetwork) => deleteSection(latestNetwork, sectionId));
      return;
    }

    if (action === 'add-train') {
      const activeGroup = network.trainGroups.find((group) => group.id === selectedTrainGroupId)
        ?? network.trainGroups[0];
      const initialRoute = activeGroup
        ? activeGroup.route.map((leg) => ({ ...leg }))
        : [];
      const initialGeometry = initialRoute.length > 0 ? getPathGeometry(network, initialRoute) : null;
      const initialStations = initialGeometry?.stations ?? [];
      patchWorkspaceState({
        groupDialogOpen: true,
        groupDialogError: '',
        groupDialogRoute: initialGeometry ? initialRoute : [],
        groupDialogOriginStationId: initialStations[0]?.id ?? '',
        groupDialogTerminusStationId: initialStations[initialStations.length - 1]?.id ?? '',
      });
      requestAnimationFrame(() => {
        const input = root.querySelector('#group-name');
        if (input instanceof HTMLInputElement) {
          input.focus();
          input.select();
        }
      });
      return;
    }

    if (action === 'append-group-route') {
      const originStationId = current.groupDialogOriginStationId;
      const terminusStationId = current.groupDialogTerminusStationId;
      const currentRoute = current.groupDialogRoute ?? [];
      const stationId = actionEl.dataset.stationId;
      if (!stationId) return;
      const nextRoute = appendRouteChoice(
        network,
        currentRoute,
        originStationId,
        terminusStationId,
        stationId,
      );
      if (!nextRoute) return;
      patchWorkspaceState({
        groupDialogRoute: nextRoute,
        groupDialogError: '',
      });
      return;
    }

    if (action === 'rebuild-group-route') {
      const currentRoute = current.groupDialogRoute ?? [];
      const nextRoute = rebuildRouteAt(network, currentRoute, Number(actionEl.dataset.stopIndex));
      if (!nextRoute) return;
      patchWorkspaceState({
        groupDialogRoute: nextRoute,
        groupDialogError: '',
      });
      return;
    }

    if (action === 'undo-group-route' || action === 'clear-group-route') {
      const currentRoute = current.groupDialogRoute ?? [];
      if (currentRoute.length === 0) return;
      patchWorkspaceState({
        groupDialogRoute: action === 'undo-group-route' ? currentRoute.slice(0, -1) : [],
        groupDialogError: '',
      });
      return;
    }

    if (action === 'suggest-group-route') {
      const originStationId = current.groupDialogOriginStationId;
      const terminusStationId = current.groupDialogTerminusStationId;
      if (!originStationId || !terminusStationId || originStationId === terminusStationId) return;
      const suggestion = findRouteBetweenStations(network, originStationId, terminusStationId);
      if (!suggestion) {
        patchWorkspaceState({
          groupDialogRoute: [],
          groupDialogError: 'No connected route exists between those stations.',
        });
        return;
      }
      patchWorkspaceState({ groupDialogRoute: suggestion, groupDialogError: '' });
      return;
    }

    const trainRouteActions = new Set([
      'append-train-route',
      'rebuild-train-route',
      'undo-train-route',
      'clear-train-route',
      'suggest-train-route',
      'reset-train-route',
      'apply-train-route',
    ]);
    if (action && trainRouteActions.has(action)) {
      const selectedId = current.selectedTrainGroupId;
      const train = network.trainGroups.find((group) => group.id === selectedId);
      if (!train) return;
      const draft = getTrainRouteDraft(current, train);
      /** @param {PathLeg[]} nextRoute */
      const patchTrainRouteDraft = (nextRoute) => {
        patchWorkspaceState({
          trainRouteDraftGroupId: train.id,
          trainRouteDraftRoute: nextRoute,
          trainRouteDraftOriginStationId: draft.originStationId,
          trainRouteDraftTerminusStationId: draft.terminusStationId,
        });
      };

      if (action === 'reset-train-route') {
        patchWorkspaceState({
          trainRouteDraftGroupId: null,
          trainRouteDraftRoute: [],
          trainRouteDraftOriginStationId: '',
          trainRouteDraftTerminusStationId: '',
        });
        return;
      }

      if (action === 'append-train-route') {
        const stationId = actionEl.dataset.stationId;
        if (!stationId) return;
        const nextRoute = appendRouteChoice(
          network,
          draft.route,
          draft.originStationId,
          draft.terminusStationId,
          stationId,
        );
        if (nextRoute) patchTrainRouteDraft(nextRoute);
        return;
      }

      if (action === 'rebuild-train-route') {
        const nextRoute = rebuildRouteAt(
          network,
          draft.route,
          Number(actionEl.dataset.stopIndex),
        );
        if (nextRoute) patchTrainRouteDraft(nextRoute);
        return;
      }

      if (action === 'undo-train-route' || action === 'clear-train-route') {
        if (draft.route.length === 0) return;
        patchTrainRouteDraft(
          action === 'undo-train-route' ? draft.route.slice(0, -1) : [],
        );
        return;
      }

      if (action === 'suggest-train-route') {
        if (
          !draft.originStationId
          || !draft.terminusStationId
          || draft.originStationId === draft.terminusStationId
        ) return;
        const suggestion = findRouteBetweenStations(
          network,
          draft.originStationId,
          draft.terminusStationId,
        );
        if (suggestion) patchTrainRouteDraft(suggestion);
        return;
      }

      if (action === 'apply-train-route') {
        const geometry = draft.route.length > 0 ? getPathGeometry(network, draft.route) : null;
        const stations = geometry?.stations ?? [];
        const complete = stations.length >= 2
          && stations[0].id === draft.originStationId
          && stations[stations.length - 1].id === draft.terminusStationId
          && new Set(stations.map((station) => station.id)).size === stations.length;
        const unchanged = draft.route.length === train.route.length
          && draft.route.every((leg, index) => {
            const actual = train.route[index];
            return actual
              && actual.sectionId === leg.sectionId
              && actual.fromStationId === leg.fromStationId
              && actual.toStationId === leg.toStationId;
          });
        if (!complete || unchanged) return;
        updateNetwork(
          (latestNetwork) => setTrainRoute(latestNetwork, train.id, draft.route),
          () => setWorkspaceState((latest) => ({
            ...latest,
            trainRouteDraftGroupId: null,
            trainRouteDraftRoute: [],
            trainRouteDraftOriginStationId: '',
            trainRouteDraftTerminusStationId: '',
          })),
        );
        return;
      }
    }

    if (action === 'select-train') {
      const trainCard = actionEl.closest('[data-train-id]');
      if (!(trainCard instanceof HTMLElement)) return;
      const trainId = trainCard.dataset.trainId;
      if (!trainId) return;
      patchWorkspaceState({ selectedTrainGroupId: trainId });
      return;
    }

    if (action === 'close-group-dialog') {
      setWorkspaceState(closeGroupDialogState);
      return;
    }

    if (action === 'delete-train') {
      const trainCard = actionEl.closest('[data-train-id]');
      if (!(trainCard instanceof HTMLElement)) return;
      const trainId = trainCard.dataset.trainId;
      const train = network.trainGroups.find((item) => item.id === trainId);
      if (!train || !trainId) return;
      openAppDialog({
        kind: 'confirm',
        action: 'delete-train',
        targetId: trainId,
        title: 'Delete train group?',
        message: `Delete "${train.name}" and its ${train.serviceCount} services?`,
        confirmLabel: 'Delete group',
        danger: true,
      });
      return;
    }

    if (action === 'reverse-train') {
      if (!selectedTrainGroupId) return;
      updateNetwork(
        (latestNetwork) => reverseTrain(latestNetwork, selectedTrainGroupId),
        () => setWorkspaceState((latest) => ({
          ...latest,
          trainRouteDraftGroupId: null,
          trainRouteDraftRoute: [],
          trainRouteDraftOriginStationId: '',
          trainRouteDraftTerminusStationId: '',
        })),
      );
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
      const field = draftSelect.dataset.routeDraftField;
      if (field !== 'originStationId' && field !== 'terminusStationId') return;
      if (draftSelect.closest('.group-dialog')) {
        const next = changeRouteDraftEndpoint(
          network,
          current.groupDialogRoute ?? [],
          current.groupDialogOriginStationId,
          current.groupDialogTerminusStationId,
          field,
          draftSelect.value,
        );
        patchWorkspaceState({
          groupDialogOriginStationId: next.originStationId,
          groupDialogTerminusStationId: next.terminusStationId,
          groupDialogRoute: next.route,
          groupDialogError: '',
        });
        return;
      }
      const selectedId = current.selectedTrainGroupId;
      const train = network.trainGroups.find((group) => group.id === selectedId);
      if (!train) return;
      const draft = getTrainRouteDraft(current, train);
      const next = changeRouteDraftEndpoint(
        network,
        draft.route,
        draft.originStationId,
        draft.terminusStationId,
        field,
        draftSelect.value,
      );
      patchWorkspaceState({
        trainRouteDraftGroupId: train.id,
        trainRouteDraftRoute: next.route,
        trainRouteDraftOriginStationId: next.originStationId,
        trainRouteDraftTerminusStationId: next.terminusStationId,
      });
      return;
    }

    const graphSelect = target.closest('[data-graph-field]');
    if (graphSelect instanceof HTMLSelectElement) {
      if (graphSelect.dataset.graphField === 'trainGroupId') {
        patchWorkspaceState({ selectedTrainGroupId: graphSelect.value });
      }
      return;
    }

    const mapSelect = target.closest('[data-map-field]');
    if (mapSelect instanceof HTMLSelectElement) {
      if (mapSelect.dataset.mapField === 'mapMode') {
        const nextMode = MAP_MODES.find((mode) => mode.id === mapSelect.value)?.id;
        if (nextMode) patchWorkspaceState({ mapMode: nextMode });
      } else if (mapSelect.dataset.mapField === 'focusLine') {
        patchWorkspaceState({ mapFocusLine: mapSelect.value });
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
      stationLinePicker.value = '';
      if (!selected) return;
      if (selected === '__new__') {
        openAppDialog({
          kind: 'prompt',
          action: 'add-station-line',
          targetId: stationId,
          title: 'New line number',
          message: `Add a line number to ${station.name}.`,
          label: 'LINE NUMBER',
          value: '',
          placeholder: 'e.g. 42',
          emptyError: 'Enter a line number.',
          confirmLabel: 'Add line',
        });
        return;
      }
      const currentLines = station.lines ?? [];
      if (currentLines.includes(selected)) return;
      updateNetwork((latestNetwork) => updateStation(
        latestNetwork,
        stationId,
        { lines: [...currentLines, selected] },
      ));
      return;
    }

    const dialogLinePicker = target.closest('[data-line-picker-dialog]');
    if (dialogLinePicker instanceof HTMLSelectElement) {
      const selected = dialogLinePicker.value;
      dialogLinePicker.value = '';
      if (!selected) return;
      if (selected === '__new__') {
        const draftName = current.stationDialogDraft?.name;
        openAppDialog({
          kind: 'prompt',
          action: 'add-dialog-line',
          title: 'New line number',
          message: draftName
            ? `Add a line number to ${draftName}.`
            : 'Add a line number to the new station.',
          label: 'LINE NUMBER',
          value: '',
          placeholder: 'e.g. 42',
          emptyError: 'Enter a line number.',
          confirmLabel: 'Add line',
        });
        return;
      }
      setWorkspaceState((latest) => {
        const draft = latest.stationDialogDraft
          ?? { name: '', tracks: DEFAULT_STATION_TRACKS, lines: [] };
        return {
          ...latest,
          stationDialogDraft: {
            ...draft,
            lines: normalizeLineNumbers([...(draft.lines ?? []), selected]),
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

    if (formName === 'app-dialog') {
      event.preventDefault();
      submitAppDialog(form);
      return;
    }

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
        patchWorkspaceState({
          stationDialogStep: 'station',
          stationDialogDraft: draft,
          stationDialogError: 'Enter a station name and a track count from 1 to 4.',
        });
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
          () => setWorkspaceState(closeStationDialogState),
        );
        if (!changed) {
          patchWorkspaceState({ stationDialogError: 'Unable to add that station.' });
        }
        return;
      }
      patchWorkspaceState({
        stationDialogStep: 'connect',
        stationDialogDraft: draft,
        stationDialogError: '',
      });
      return;
    }

    if (formName === 'station-connect') {
      event.preventDefault();
      const draft = current.stationDialogDraft;
      if (!draft) {
        patchWorkspaceState({
          stationDialogStep: 'station',
          stationDialogError: 'Enter the new station details first.',
        });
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
        patchWorkspaceState({
          stationDialogError: 'Choose an existing station and valid section values.',
        });
        return;
      }
      updateNetwork(() => nextNetwork, () => {
        setWorkspaceState(closeStationDialogState);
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
        patchWorkspaceState({
          sectionDialogError: 'Choose two different unconnected stations and valid section values.',
        });
        return;
      }
      updateNetwork(() => nextNetwork, () => {
        setWorkspaceState(closeSectionDialogState);
      });
      return;
    }

    if (formName !== 'train-group') return;
    event.preventDefault();
    const route = current.groupDialogRoute;
    const routeGeometry = route ? getPathGeometry(network, route) : null;
    const originStationId = current.groupDialogOriginStationId;
    const terminusStationId = current.groupDialogTerminusStationId;
    const routeStations = routeGeometry?.stations ?? [];
    if (
      !route
      || !routeGeometry
      || routeStations[0]?.id !== originStationId
      || routeStations[routeStations.length - 1]?.id !== terminusStationId
    ) {
      patchWorkspaceState({
        groupDialogError: 'Build a complete route from origin to terminus before creating the group.',
      });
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
      patchWorkspaceState({ groupDialogError: errorMessage(error) });
      return;
    }
    if (!isValidGroupName(name) || !isValidServiceCount(serviceCount)
      || !isValidIntervalMinutes(intervalMinutes)) {
      patchWorkspaceState({
        groupDialogError: `Enter a name, 1–${MAX_GROUP_SERVICES} services, and an interval from 1–${MAX_GROUP_INTERVAL_MINUTES} minutes.`,
      });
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
      () => setWorkspaceState((latest) => ({
        ...closeGroupDialogState(latest),
        selectedTrainGroupId: groupId,
      })),
    );
  };

  /** @param {KeyboardEvent} event */
  const handleKeydown = (event) => {
    if (event.key === 'Escape') {
      const current = state;
      if (current.page !== 'error' && current.dialog) {
        closeAppDialog();
        return;
      }
      if (current.page === 'workspace' && current.groupDialogOpen) {
        setWorkspaceState(closeGroupDialogState);
        return;
      }
      if (current.page === 'workspace' && current.stationDialogOpen) {
        setWorkspaceState(closeStationDialogState);
        return;
      }
      if (current.page === 'workspace' && current.sectionDialogOpen) {
        setWorkspaceState(closeSectionDialogState);
        return;
      }
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void persistence.persistNow();
    }
  };

  root.addEventListener('click', handleClick);
  root.addEventListener('submit', handleSubmit);
  root.addEventListener('click', (event) => {
    const target = asElement(event.target);
    if (!(target instanceof Element) || !target.matches('.group-dialog-backdrop')) return;
    if (target.classList.contains('app-dialog-backdrop')) {
      closeAppDialog();
      return;
    }
    setWorkspaceState(closeAllDialogsState);
  });
  root.addEventListener('change', handleChange);
  document.addEventListener('keydown', handleKeydown);
  window.addEventListener('popstate', () => {
    void loadRoute(window.location.pathname, window.location.search);
  });

  void loadRoute(window.location.pathname, window.location.search);
};

const root = document.querySelector('#app');
if (!(root instanceof HTMLElement)) throw new Error('Missing #app root element');
createApp(root);
