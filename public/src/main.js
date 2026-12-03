import { createLine, fetchLine, fetchLines, saveLine } from './api.js';
import {
  addStation,
  addTrainGroup,
  deleteStation,
  deleteTrainGroup,
  reverseTrain,
  updateStation,
  updateTrainGroup,
  updateTrainRoute,
  updateTimetableRow,
  updateTrainDeparture,
} from './domain.js';
import { createId, parseTime, slugify } from './utils.js';
import { DEFAULT_GROUP_DEPARTURE, renderApp } from './view.js';
import { MAX_GROUP_INTERVAL_MINUTES, MAX_GROUP_SERVICES } from './constants.js';

const VALID_VIEWS = Object.freeze(['infrastructure', 'timetable', 'graph']);
const SAVE_DEBOUNCE_MS = 260;
const DEPARTURE_INPUT_SELECTOR = '[data-train-field="departure"]';

const parseRoute = (search) => {
  const params = new URLSearchParams(search);
  const lineId = params.get('line');
  if (!lineId) return { page: 'picker' };

  const view = params.get('view');
  if (!VALID_VIEWS.includes(view)) {
    return { page: 'error', error: `Invalid view "${String(view)}". Expected infrastructure, timetable, or graph.` };
  }
  return { page: 'workspace', lineId, view };
};

const downloadBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
};

const createApp = (root) => {
  let state = {
    page: 'picker',
    lines: [],
    loading: true,
    groupDialogOpen: false,
    groupDialogError: '',
    lineDialogOpen: false,
    lineDialogError: '',
  };
  let saveTimer = null;
  let projectRevision = 0;
  let saveInProgress = false;
  let saveRequested = false;
  const syncChannel = typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel('railgraph-project-sync');

  const renderState = () => {
    if (root.querySelector(DEPARTURE_INPUT_SELECTOR) === document.activeElement) return;
    root.innerHTML = renderApp(state);
  };

  const setState = (updater) => {
    state = typeof updater === 'function' ? updater(state) : updater;
    renderState();
  };

  const persistNow = async () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (state.page !== 'workspace' || !state.project) return;
    if (saveInProgress) {
      saveRequested = true;
      return;
    }

    saveInProgress = true;
    try {
      do {
        saveRequested = false;
        if (state.page !== 'workspace' || !state.project) break;

        const { lineId, project } = state;
        const revision = projectRevision;
        setState((current) => (
          current.lineId === lineId
            ? { ...current, saveStatus: 'Saving…', saveError: false }
            : current
        ));

        try {
          await saveLine(lineId, project);
          if (state.page === 'workspace' && state.lineId === lineId) {
            if (projectRevision !== revision) {
              saveRequested = true;
            } else {
              setState((current) => ({ ...current, saveStatus: 'Saved', saveError: false }));
            }
          }
        } catch (error) {
          setState((current) => (
            current.lineId === lineId
              ? { ...current, saveStatus: `Save failed: ${error.message}`, saveError: true }
              : current
          ));
          break;
        }
      } while (saveRequested);
    } finally {
      saveInProgress = false;
      if (saveRequested) persistNow();
    }
  };

  const scheduleSave = () => {
    clearTimeout(saveTimer);
    setState((current) => ({ ...current, saveStatus: 'Saving…', saveError: false }));
    saveTimer = setTimeout(persistNow, SAVE_DEBOUNCE_MS);
  };

  const updateProject = (transform, postUpdate) => {
    if (state.page !== 'workspace' || !state.project) return;
    const nextProject = transform(state.project);
    if (nextProject === state.project) {
      renderState();
      return;
    }

    const nextSelectedTrainGroupId = nextProject.trainGroups.some((group) => group.id === state.selectedTrainGroupId)
      ? state.selectedTrainGroupId
      : nextProject.trainGroups.length > 0
        ? nextProject.trainGroups[0].id
        : null;

    projectRevision += 1;
    setState((current) => ({
      ...current,
      project: nextProject,
      selectedTrainGroupId: nextSelectedTrainGroupId,
    }));

    syncChannel?.postMessage({ lineId: state.lineId, project: nextProject });
    if (postUpdate) postUpdate(nextProject);
    scheduleSave();
  };

  const loadRoute = async (search) => {
    clearTimeout(saveTimer);
    saveTimer = null;
    const route = parseRoute(search);

    if (route.page === 'error') {
      setState(route);
      return;
    }

    if (route.page === 'picker') {
      setState({ page: 'picker', lines: [], loading: true });
      try {
        const lines = await fetchLines();
        setState({ page: 'picker', lines, loading: false });
      } catch (error) {
        setState({ page: 'error', error: error.message });
      }
      return;
    }

    if (state.page === 'workspace' && state.lineId === route.lineId && state.project) {
      setState((current) => ({ ...current, view: route.view }));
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
      });
    } catch (error) {
      setState({ page: 'error', error: error.message });
    }
  };

  const navigate = (href) => {
    const url = new URL(href, window.location.origin);
    window.history.pushState(null, '', `${url.pathname}${url.search}`);
    loadRoute(url.search);
  };

  const handleClick = (event) => {
    const navLink = event.target.closest('a[data-nav]');
    if (navLink) {
      event.preventDefault();
      navigate(navLink.getAttribute('href'));
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;

    const { action } = actionEl.dataset;

    if (action === 'open-line-dialog') {
      setState((current) => ({
        ...current,
        lineDialogOpen: true,
        lineDialogError: '',
      }));
      requestAnimationFrame(() => {
        const input = root.querySelector('#line-name');
        input?.focus();
        input?.select();
      });
      return;
    }

    if (action === 'close-line-dialog') {
      setState((current) => ({
        ...current,
        lineDialogOpen: false,
        lineDialogError: '',
      }));
      return;
    }

    if (action === 'add-station') {
      const id = createId('station');
      updateProject(
        (project) => addStation(project, { id, name: 'New station' }),
        () => {
          const input = root.querySelector(`[data-station-id="${id}"] [data-station-field="name"]`);
          input?.focus();
          input?.select();
        },
      );
      return;
    }

    if (action === 'delete-station') {
      const stationId = actionEl.closest('[data-station-id]').dataset.stationId;
      updateProject((project) => deleteStation(project, stationId));
      return;
    }

    if (action === 'add-train') {
      setState((current) => ({
        ...current,
        groupDialogOpen: true,
        groupDialogError: '',
      }));
      requestAnimationFrame(() => {
        const input = root.querySelector('#group-name');
        input?.focus();
        input?.select();
      });
      return;
    }

    if (action === 'select-train') {
      const trainId = actionEl.closest('[data-train-id]').dataset.trainId;
      setState((current) => ({ ...current, selectedTrainGroupId: trainId }));
      return;
    }

    if (action === 'close-group-dialog') {
      setState((current) => ({
        ...current,
        groupDialogOpen: false,
        groupDialogError: '',
      }));
      return;
    }

    if (action === 'delete-train') {
      const trainId = actionEl.closest('[data-train-id]').dataset.trainId;
      const train = state.project.trainGroups.find((item) => item.id === trainId);
      if (!train || !window.confirm(`Delete group "${train.name}" and its ${train.serviceCount} services?`)) return;
      updateProject((project) => deleteTrainGroup(project, trainId));
      return;
    }

    if (action === 'reverse-train') {
      updateProject((project) => reverseTrain(project, state.selectedTrainGroupId));
      return;
    }

    if (action === 'export-json') {
      const blob = new Blob([JSON.stringify(state.project, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `${slugify(state.project.name)}-railgraph.json`);
      return;
    }

    if (action === 'download-svg') {
      const svg = root.querySelector('#train-chart');
      const source = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([source], { type: 'image/svg+xml' });
      downloadBlob(blob, `${slugify(state.project.name)}-graph.svg`);
    }
  };

  const handleChange = (event) => {
    const stationInput = event.target.closest('[data-station-field]');
    if (stationInput) {
      const stationId = stationInput.closest('[data-station-id]').dataset.stationId;
      const field = stationInput.dataset.stationField;
      const value = field === 'name'
        ? stationInput.value
        : field === 'stoppable'
          ? stationInput.value === 'true'
          : Number(stationInput.value);
      updateProject((project) => updateStation(project, stationId, { [field]: value }));
      return;
    }

    const trainInput = event.target.closest('[data-train-field]');
    if (trainInput) {
      const field = trainInput.dataset.trainField;
      if (field === 'name') {
        updateProject((project) => updateTrainGroup(
          project,
          state.selectedTrainGroupId,
          { name: trainInput.value },
        ));
      } else if (field === 'originStationId' || field === 'terminusStationId') {
        updateProject((project) => {
          const train = project.trainGroups.find((item) => item.id === state.selectedTrainGroupId);
          if (!train) return project;
          const originStationId = field === 'originStationId' ? trainInput.value : train.originStationId;
          const terminusStationId = field === 'terminusStationId' ? trainInput.value : train.terminusStationId;
          return updateTrainRoute(project, train.id, originStationId, terminusStationId);
        });
      } else if (field === 'serviceCount' || field === 'intervalMinutes') {
        updateProject((project) => updateTrainGroup(
          project,
          state.selectedTrainGroupId,
          { [field]: Number(trainInput.value) },
        ));
      } else if (field === 'departure') {
        try {
          updateProject((project) => updateTrainDeparture(project, state.selectedTrainGroupId, trainInput.value));
        } catch {
          renderState();
        }
      }
      return;
    }

    const timetableInput = event.target.closest('[data-timetable-field]');
    if (timetableInput) {
      const rowIndex = Number(timetableInput.closest('[data-row-index]').dataset.rowIndex);
      const field = timetableInput.dataset.timetableField;
      const patch = field === 'stop'
        ? { stop: timetableInput.value === 'true' }
        : { [field]: Number(timetableInput.value) };
      updateProject((project) => updateTimetableRow(project, state.selectedTrainGroupId, rowIndex, patch));
    }
  };

  const handleSubmit = (event) => {
    const lineForm = event.target.closest('[data-form="new-line"]');
    if (lineForm) {
      event.preventDefault();
      const name = String(new FormData(lineForm).get('name') ?? '').trim();
      if (!name) {
        setState((current) => ({ ...current, lineDialogError: 'Enter a line name.' }));
        return;
      }

      const lineId = slugify(name);
      if (!lineId) {
        setState((current) => ({
          ...current,
          lineDialogError: 'Use at least one letter or number in the line name.',
        }));
        return;
      }

      const project = {
        name,
        stations: [
          {
            id: 'station-1',
            name: 'Origin',
            distance: 0,
            speed: 80,
            tracks: 1,
            stoppable: true,
            sectionTracks: 2,
          },
          {
            id: 'station-2',
            name: 'Destination',
            distance: 10,
            speed: 0,
            tracks: 1,
            stoppable: true,
            sectionTracks: 2,
          },
        ],
        trainGroups: [],
      };

      createLine(lineId, project)
        .then(() => navigate(`/?line=${encodeURIComponent(lineId)}&view=infrastructure`))
        .catch((error) => {
          setState((current) => ({ ...current, lineDialogError: error.message }));
        });
      return;
    }

    const form = event.target.closest('[data-form="train-group"]');
    if (!form) return;
    event.preventDefault();

    const formData = new FormData(form);
    const name = String(formData.get('name') ?? '').trim();
    const startTime = String(formData.get('startTime') ?? '');
    const serviceCount = Number(formData.get('serviceCount'));
    const intervalMinutes = Number(formData.get('intervalMinutes'));
    try {
      parseTime(startTime);
    } catch (error) {
      setState((current) => ({ ...current, groupDialogError: error.message }));
      return;
    }
    if (!name || !Number.isInteger(serviceCount) || serviceCount < 1 || serviceCount > MAX_GROUP_SERVICES
      || !Number.isInteger(intervalMinutes) || intervalMinutes < 1
      || intervalMinutes > MAX_GROUP_INTERVAL_MINUTES) {
      setState((current) => ({
        ...current,
        groupDialogError: `Enter a name, 1–${MAX_GROUP_SERVICES} services, and an interval from 1–${MAX_GROUP_INTERVAL_MINUTES} minutes.`,
      }));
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
      () => setState((current) => ({
        ...current,
        selectedTrainGroupId: groupId,
        groupDialogOpen: false,
        groupDialogError: '',
      })),
    );
  };

  const handleKeydown = (event) => {
    if (event.key === 'Escape' && state.lineDialogOpen) {
      setState((current) => ({
        ...current,
        lineDialogOpen: false,
        lineDialogError: '',
      }));
      return;
    }

    if (event.key === 'Escape' && state.groupDialogOpen) {
      setState((current) => ({
        ...current,
        groupDialogOpen: false,
        groupDialogError: '',
      }));
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      persistNow();
    }
  };

  root.addEventListener('click', handleClick);
  root.addEventListener('submit', handleSubmit);
  root.addEventListener('click', (event) => {
    if (event.target.matches('.group-dialog-backdrop')) {
      if (state.lineDialogOpen) {
        setState((current) => ({
          ...current,
          lineDialogOpen: false,
          lineDialogError: '',
        }));
        return;
      }
      setState((current) => ({
        ...current,
        groupDialogOpen: false,
        groupDialogError: '',
      }));
    }
  });
  root.addEventListener('change', handleChange);
  root.addEventListener('focusout', (event) => {
    if (event.target.matches(DEPARTURE_INPUT_SELECTOR)) {
      requestAnimationFrame(renderState);
    }
  });
  document.addEventListener('keydown', handleKeydown);
  window.addEventListener('popstate', () => loadRoute(window.location.search));
  syncChannel?.addEventListener('message', ({ data }) => {
    if (
      state.page !== 'workspace'
      || !state.project
      || data?.lineId !== state.lineId
      || !data.project
    ) return;

    projectRevision += 1;
    const selectedTrainGroupId = data.project.trainGroups.some((group) => group.id === state.selectedTrainGroupId)
      ? state.selectedTrainGroupId
      : data.project.trainGroups[0]?.id ?? null;
    setState((current) => ({
      ...current,
      project: data.project,
      selectedTrainGroupId,
    }));
  });

  loadRoute(window.location.search);
};

createApp(document.querySelector('#app'));