import { saveNetwork } from './api.js';

/** @typedef {import('./types.js').Network} Network */

const SAVE_DEBOUNCE_MS = 260;

/**
 * @typedef {object} PersistenceOptions
 * @property {() => string | null} getNetworkSlug
 * @property {() => Network | null} getNetwork
 * @property {() => boolean} isWorkspace
 * @property {(saveStatus: string, saveError: boolean) => void} onSaveStatus
 * @property {(error: unknown) => void} onSaveError
 * @property {(network: Network) => void} onRemoteNetwork
 */

/**
 * Owns save debouncing/retries and cross-tab network synchronisation.
 * @param {PersistenceOptions} options
 */
export const createPersistence = ({
  getNetworkSlug,
  getNetwork,
  isWorkspace,
  onSaveStatus,
  onSaveError,
  onRemoteNetwork,
}) => {
  /** @type {number | null} */
  let saveTimer = null;
  let revision = 0;
  let saveInProgress = false;
  let saveRequested = false;
  const syncChannel = typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel('railgraph-network-sync');

  const cancelPendingSave = () => {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
  };

  const persistNow = async () => {
    cancelPendingSave();
    if (!getNetwork()) return;
    if (saveInProgress) {
      saveRequested = true;
      return;
    }

    saveInProgress = true;
    let failed = false;
    try {
      do {
        saveRequested = false;
        const slug = getNetworkSlug();
        const network = getNetwork();
        if (!slug || !network) break;

        const revisionAtStart = revision;
        if (isWorkspace()) onSaveStatus('Saving…', false);

        try {
          await saveNetwork(slug, network);
        } catch (error) {
          if (getNetworkSlug() === slug) {
            onSaveStatus('Save failed', true);
            onSaveError(error);
          }
          failed = true;
          saveRequested = false;
          break;
        }

        if (getNetworkSlug() === slug && isWorkspace()) {
          if (revision !== revisionAtStart) {
            saveRequested = true;
          } else {
            onSaveStatus('Saved', false);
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
    onSaveStatus('Saving…', false);
    saveTimer = window.setTimeout(() => {
      void persistNow();
    }, SAVE_DEBOUNCE_MS);
  };

  const noteNetworkChanged = () => {
    revision += 1;
  };

  /**
   * @param {string} slug
   * @param {Network} network
   */
  const broadcastNetwork = (slug, network) => {
    syncChannel?.postMessage({ slug, network });
  };

  syncChannel?.addEventListener('message', (event) => {
    const data = /** @type {{ slug?: unknown, network?: Network } | null} */ (event.data);
    if (!getNetwork() || !data || typeof data.slug !== 'string' || !data.network) return;
    if (data.slug !== getNetworkSlug()) return;

    const network = data.network;
    revision += 1;
    onRemoteNetwork(network);
  });

  return {
    persistNow,
    scheduleSave,
    cancelPendingSave,
    noteNetworkChanged,
    broadcastNetwork,
  };
};
