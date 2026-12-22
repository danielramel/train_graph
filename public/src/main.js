import { fetchLine, fetchLines, saveLine } from './api.js';
import {
  addStation,
  addTrainGroup,
  deleteStation,
  deleteTrainGroup,
  expandTrainGroups,
  reverseTrain,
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
import { MAX_GROUP_INTERVAL_MINUTES, MAX_GROUP_SERVICES } from './constants.js';
import {
  isValidGroupName,
  isValidIntervalMinutes,
  isValidServiceCount,
} from './validation.js';

/** @typedef {import('./types.js').AppState} AppState */
/** @typedef {import('./types.js').PickerState} PickerState */
/** @typedef {import('./types.js').Project} Project */
/** @typedef {import('./types.js').StationPatch} StationPatch */
/** @typedef {import('./types.js').TimetableRowPatch} TimetableRowPatch */
/** @typedef {import('./types.js').TrainGroupPatch} TrainGroupPatch */
/** @typedef {'infrastructure' | 'timetable' | 'graph'} WorkspaceView */

/**
 * @typedef {{ page: 'picker' }
 *   | { page: 'error', error: string }
 *   | { page: 'workspace', lineId: string, view: WorkspaceView }} Route
 */

const SAVE_DEBOUNCE_MS = 260;

/** @param {string | null} value @returns {value is WorkspaceView} */
const isWorkspaceView = (value) => (
  value === 'infrastructure' || value === 'timetable' || value === 'graph'
);

/** @param {string} search @returns {Route} */
const parseRoute = (search) => {
  const params = new URLSearchParams(search);
  const lineId = params.get('line');
  if (!lineId) return { page: 'picker' };

  const view = params.get('view');
  if (!isWorkspaceView(view)) {
    return { page: 'error', error: `Invalid view "${String(view)}". Expected infrastructure, timetable, or graph.` };
  }
  return { page: 'workspace', lineId, view };
};

/** @param {unknown} error @returns {string} */
const errorMessage = (error) => (
  error instanceof Error ? error.message : String(error)
);

/** @returns {PickerState} */
const createEmptyPickerState = () => ({
  page: 'picker',
  lines: [],
  loading: true,
  groupDialogOpen: false,
  groupDialogError: '',
  toast: null,
});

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
  let state = createEmptyPickerState();
  /** @type {number | null} */
  let saveTimer = null;
  /** @type {number | null} */
  let toastTimer = null;
  let toastId = 0;
  let projectRevision = 0;
  let saveInProgress = false;
  let saveRequested = false;
  /** @type {ResizeObserver | null} */
  let graphResizeObserver = null;
  /** @type {Element | null} */
  let graphObservedWrap = null;
  /** @type {{ svg: SVGSVGElement, project: Project, height: number } | null} */
  let renderedGraph = null;
  const syncChannel = typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel('railgraph-project-sync');

  const updateGraphSvg = () => {
    const current = state;
    if (current.page !== 'workspace' || current.view !== 'graph' || !current.project) return;
    const wrap = root.querySelector('.chart-wrap');
    const svg = root.querySelector('#train-chart');
    if (!(wrap instanceof HTMLElement) || !(svg instanceof SVGSVGElement)) return;

    const services = expandTrainGroups(current.project.trainGroups);
    if (services.length === 0) return;

    const styles = window.getComputedStyle(wrap);
    const verticalPadding = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
    const height = Math.max(240, Math.floor(wrap.clientHeight - verticalPadding));

    if (
      renderedGraph
      && renderedGraph.svg === svg
      && renderedGraph.project === current.project
      && renderedGraph.height === height
    ) {
      return;
    }

    const graph = buildTrainGraph(current.project.stations, services, { height });
    svg.setAttribute('width', String(graph.width));
    svg.setAttribute('height', String(graph.height));
    svg.setAttribute('viewBox', graph.viewBox);
    svg.innerHTML = graph.markup;
    renderedGraph = { svg, project: current.project, height };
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

  const renderState = () => {
    patchRoot(root, renderApp(state));
    observeGraphHeight();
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
   * @param {string} lineId
   * @param {string} saveStatus
   * @param {boolean} saveError
   */
  const setWorkspaceSaveState = (lineId, saveStatus, saveError) => {
    setState((current) => (
      current.page === 'workspace' && current.lineId === lineId
        ? { ...current, saveStatus, saveError }
        : current
    ));
  };

  const persistNow = async () => {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    if (state.page !== 'workspace' || !state.project) return;
    if (saveInProgress) {
      saveRequested = true;
      return;
    }

    saveInProgress = true;
    let failed = false;
    try {
      do {
        saveRequested = false;
        if (state.page !== 'workspace' || !state.project) break;

        const { lineId, project } = state;
        const revision = projectRevision;
        setWorkspaceSaveState(lineId, 'Saving…', false);

        try {
          await saveLine(lineId, project);
        } catch (error) {
          setWorkspaceSaveState(lineId, 'Save failed', true);
          showErrorToast(`Save failed: ${errorMessage(error)}`);
          failed = true;
          saveRequested = false;
          break;
        }

        if (state.page === 'workspace' && state.lineId === lineId) {
          if (projectRevision !== revision) {
            saveRequested = true;
          } else {
            setWorkspaceSaveState(lineId, 'Saved', false);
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
   * @param {(project: Project) => Project} transform
   * @param {(project: Project) => void} [postUpdate]
   * @returns {boolean}
   */
  const updateProject = (transform, postUpdate) => {
    const current = state;
    if (current.page !== 'workspace' || !current.project) return false;
    const nextProject = transform(current.project);
    if (nextProject === current.project) {
      renderState();
      return false;
    }

    const nextSelectedTrainGroupId = nextProject.trainGroups.some((group) => group.id === current.selectedTrainGroupId)
      ? current.selectedTrainGroupId
      : nextProject.trainGroups.length > 0
        ? nextProject.trainGroups[0].id
        : null;

    projectRevision += 1;
    const lineId = current.lineId;
    setState((latest) => (
      latest.page === 'workspace' && latest.lineId === lineId
        ? {
          ...latest,
          project: nextProject,
          selectedTrainGroupId: nextSelectedTrainGroupId,
        }
        : latest
    ));

    syncChannel?.postMessage({ lineId, project: nextProject });
    postUpdate?.(nextProject);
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

    if (route.page === 'picker') {
      setState(createEmptyPickerState());
      try {
        const lines = await fetchLines();
        setState({ ...createEmptyPickerState(), lines, loading: false });
      } catch (error) {
        setState({ page: 'error', error: errorMessage(error) });
      }
      return;
    }

    if (state.page === 'workspace' && state.lineId === route.lineId && state.project) {
      setState((current) => (
        current.page === 'workspace' ? { ...current, view: route.view } : current
      ));
      return;
    }

    setState({
      page: 'workspace',
      lineId: route.lineId,
      view: route.view,
      project: null,
      selectedTrainGroupId: null,
      loading: true,
      saveStatus: 'Saved',
      saveError: false,
      toast: null,
      groupDialogOpen: false,
      groupDialogError: '',
    });

    try {
      const project = await fetchLine(route.lineId);
      projectRevision += 1;
      setState({
        page: 'workspace',
        lineId: route.lineId,
        view: route.view,
        project,
        selectedTrainGroupId: project.trainGroups.length > 0 ? project.trainGroups[0].id : null,
        loading: false,
        saveStatus: 'Saved',
        saveError: false,
        toast: null,
        groupDialogOpen: false,
        groupDialogError: '',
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
    if (current.page !== 'workspace' || !current.project) return;
    const project = current.project;
    const selectedTrainGroupId = current.selectedTrainGroupId;
    const { action } = actionEl.dataset;

    if (action === 'add-station') {
      const id = createId('station');
      updateProject(
        (latestProject) => addStation(latestProject, { id, name: 'New station' }),
        () => {
          const input = root.querySelector(`[data-station-id="${id}"] [data-station-field="name"]`);
          if (input instanceof HTMLInputElement) {
            input.focus();
            input.select();
          }
        },
      );
      return;
    }

    if (action === 'delete-station') {
      const stationRow = actionEl.closest('[data-station-id]');
      if (!(stationRow instanceof HTMLElement)) return;
      const stationId = stationRow.dataset.stationId;
      if (!stationId) return;
      updateProject((latestProject) => deleteStation(latestProject, stationId));
      return;
    }

    if (action === 'add-train') {
      setState((latest) => (
        latest.page === 'workspace'
          ? { ...latest, groupDialogOpen: true, groupDialogError: '' }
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
          ? { ...latest, groupDialogOpen: false, groupDialogError: '' }
          : latest
      ));
      return;
    }

    if (action === 'delete-train') {
      const trainCard = actionEl.closest('[data-train-id]');
      if (!(trainCard instanceof HTMLElement)) return;
      const trainId = trainCard.dataset.trainId;
      const train = project.trainGroups.find((item) => item.id === trainId);
      if (!train || !window.confirm(`Delete group "${train.name}" and its ${train.serviceCount} services?`)) return;
      updateProject((latestProject) => deleteTrainGroup(latestProject, trainId ?? ''));
      return;
    }

    if (action === 'reverse-train') {
      if (!selectedTrainGroupId) return;
      updateProject((latestProject) => reverseTrain(latestProject, selectedTrainGroupId));
      return;
    }

    if (action === 'step-departure') {
      const step = Number(actionEl.dataset.step);
      const train = project.trainGroups.find((item) => item.id === selectedTrainGroupId);
      if (!train || !Number.isInteger(step)) return;
      const nextDeparture = formatTime(parseTime(train.timetable[0].arrival) + step);
      updateProject((latestProject) => updateTrainDeparture(latestProject, train.id, nextDeparture));
      return;
    }

    if (action === 'download-svg') {
      const svg = root.querySelector('#train-chart');
      if (!(svg instanceof SVGSVGElement)) return;
      const source = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([source], { type: 'image/svg+xml' });
      downloadBlob(blob, `${slugify(project.name)}-graph.svg`);
    }
  };

  /** @param {Event} event */
  const handleChange = (event) => {
    const target = asElement(event.target);
    if (!target) return;
    const current = state;
    if (current.page !== 'workspace' || !current.project) return;
    const project = current.project;

    const stationInput = target.closest('[data-station-field]');
    if (stationInput instanceof HTMLInputElement) {
      const stationRow = stationInput.closest('[data-station-id]');
      if (!(stationRow instanceof HTMLElement)) return;
      const stationId = stationRow.dataset.stationId;
      const field = stationInput.dataset.stationField;
      if (!stationId || !field) return;
      const value = field === 'name' ? stationInput.value : Number(stationInput.value);
      const changed = updateProject((latestProject) => updateStation(
        latestProject,
        stationId,
        /** @type {StationPatch} */ ({ [field]: value }),
      ));
      if (!changed) {
        const station = project.stations.find((item) => item.id === stationId);
        if (station) {
          stationInput.value = field === 'name'
            ? station.name
            : String(/** @type {Record<string, unknown>} */ (/** @type {unknown} */ (station))[field] ?? '');
        }
      }
      return;
    }

    const trainInput = target.closest('[data-train-field]');
    if (trainInput instanceof HTMLInputElement || trainInput instanceof HTMLSelectElement) {
      const selectedId = current.selectedTrainGroupId;
      const activeTrain = project.trainGroups.find((item) => item.id === selectedId);
      if (!selectedId || !activeTrain) return;
      const field = trainInput.dataset.trainField;
      if (!field) return;

      if (field === 'name') {
        const changed = updateProject((latestProject) => updateTrainGroup(
          latestProject,
          selectedId,
          { name: trainInput.value },
        ));
        if (!changed) trainInput.value = activeTrain.name;
      } else if (field === 'originStationId' || field === 'terminusStationId') {
        const changed = updateProject((latestProject) => {
          const train = latestProject.trainGroups.find((item) => item.id === selectedId);
          if (!train) return latestProject;
          const originStationId = field === 'originStationId' ? trainInput.value : train.originStationId;
          const terminusStationId = field === 'terminusStationId' ? trainInput.value : train.terminusStationId;
          return updateTrainRoute(latestProject, train.id, originStationId, terminusStationId);
        });
        if (!changed) trainInput.value = activeTrain[field];
      } else if (
        field === 'serviceCount'
        || field === 'intervalMinutes'
        || field === 'acceleration'
        || field === 'deceleration'
      ) {
        const changed = updateProject((latestProject) => updateTrainGroup(
          latestProject,
          selectedId,
          /** @type {TrainGroupPatch} */ ({ [field]: Number(trainInput.value) }),
        ));
        if (!changed) {
          trainInput.value = String(activeTrain[field] ?? '');
        }
      } else if (field === 'departure') {
        try {
          updateProject((latestProject) => updateTrainDeparture(latestProject, selectedId, trainInput.value));
        } catch {
          trainInput.value = activeTrain.timetable[0].arrival;
        }
      }
      return;
    }

    const timetableInput = target.closest('[data-timetable-field]');
    if (timetableInput instanceof HTMLInputElement || timetableInput instanceof HTMLSelectElement) {
      const selectedId = current.selectedTrainGroupId;
      const activeTrain = project.trainGroups.find((item) => item.id === selectedId);
      if (!selectedId || !activeTrain) return;
      const rowEl = timetableInput.closest('[data-row-index]');
      if (!(rowEl instanceof HTMLElement)) return;
      const rowIndex = Number(rowEl.dataset.rowIndex);
      const field = timetableInput.dataset.timetableField;
      if (!field) return;
      const patch = field === 'stops'
        ? /** @type {TimetableRowPatch} */ ({ stops: timetableInput.value === 'true' })
        : /** @type {TimetableRowPatch} */ ({ [field]: Number(timetableInput.value) });
      const changed = updateProject((latestProject) => updateTimetableRow(
        latestProject,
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
          timetableInput.value = String(
            /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (row))[field] ?? '',
          );
        }
      }
    }
  };

  /** @param {SubmitEvent} event */
  const handleSubmit = (event) => {
    const target = asElement(event.target);
    const form = target?.closest('[data-form="train-group"]');
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();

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
    updateProject(
      (project) => addTrainGroup(project, {
        id: groupId,
        name,
        startTime,
        serviceCount,
        intervalMinutes,
      }),
      () => setState((latest) => (
        latest.page === 'workspace'
          ? {
            ...latest,
            selectedTrainGroupId: groupId,
            groupDialogOpen: false,
            groupDialogError: '',
          }
          : latest
      )),
    );
  };

  /** @param {KeyboardEvent} event */
  const handleKeydown = (event) => {
    if (event.key === 'Escape' && state.page !== 'error' && state.groupDialogOpen) {
      setState((latest) => (
        latest.page !== 'error'
          ? { ...latest, groupDialogOpen: false, groupDialogError: '' }
          : latest
      ));
      return;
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
    setState((latest) => (
      latest.page === 'workspace'
        ? { ...latest, groupDialogOpen: false, groupDialogError: '' }
        : latest
    ));
  });
  root.addEventListener('change', handleChange);
  document.addEventListener('keydown', handleKeydown);
  window.addEventListener('popstate', () => {
    void loadRoute(window.location.search);
  });
  syncChannel?.addEventListener('message', (event) => {
    const data = /** @type {{ lineId?: string, project?: Project } | null} */ (event.data);
    if (
      state.page !== 'workspace'
      || !state.project
      || !data
      || data.lineId !== state.lineId
      || !data.project
    ) return;

    const currentLineId = state.lineId;
    const project = data.project;
    projectRevision += 1;
    setState((latest) => {
      if (latest.page !== 'workspace' || latest.lineId !== currentLineId) return latest;
      const selectedTrainGroupId = project.trainGroups.some((group) => group.id === latest.selectedTrainGroupId)
        ? latest.selectedTrainGroupId
        : project.trainGroups[0]?.id ?? null;
      return { ...latest, project, selectedTrainGroupId };
    });
  });

  void loadRoute(window.location.search);
};

const root = document.querySelector('#app');
if (!(root instanceof HTMLElement)) throw new Error('Missing #app root element');
createApp(root);
