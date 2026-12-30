import { validateNetwork } from './schema.js';

/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').NetworkSummary} NetworkSummary */

/**
 * @param {Response} response
 * @returns {Promise<any>}
 */
const parseJsonResponse = async (response) => {
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error);
  }
  return payload;
};

/**
 * @param {unknown} value
 * @returns {NetworkSummary}
 */
const validateNetworkSummary = (value) => {
  if (!value || typeof value !== 'object') throw new Error('Invalid network list response');
  const item = /** @type {Record<string, unknown>} */ (value);
  if (typeof item.slug !== 'string' || !item.slug || typeof item.name !== 'string' || !item.name) {
    throw new Error('Invalid network list response');
  }
  return {
    slug: item.slug,
    name: item.name,
    stationCount: typeof item.stationCount === 'number' ? item.stationCount : 0,
    sectionCount: typeof item.sectionCount === 'number' ? item.sectionCount : 0,
    trainGroupCount: typeof item.trainGroupCount === 'number' ? item.trainGroupCount : 0,
  };
};

/** @returns {Promise<NetworkSummary[]>} */
export const fetchNetworks = async () => {
  const response = await fetch('/api/networks');
  const data = await parseJsonResponse(response);
  if (!Array.isArray(data)) throw new Error('Invalid network list response');
  return data.map(validateNetworkSummary);
};

/**
 * @param {{ name: string, duplicateFrom?: string }} options
 * @returns {Promise<NetworkSummary>}
 */
export const createNetwork = async ({ name, duplicateFrom }) => {
  const response = await fetch('/api/networks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(duplicateFrom ? { name, duplicateFrom } : { name }),
  });
  return validateNetworkSummary(await parseJsonResponse(response));
};

/**
 * @param {string} slug
 * @param {string} name
 * @returns {Promise<NetworkSummary>}
 */
export const renameNetwork = async (slug, name) => {
  const response = await fetch(`/api/networks/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return validateNetworkSummary(await parseJsonResponse(response));
};

/**
 * @param {string} slug
 * @returns {Promise<void>}
 */
export const deleteNetwork = async (slug) => {
  const response = await fetch(`/api/networks/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
  });
  await parseJsonResponse(response);
};

/**
 * @param {string} slug
 * @returns {Promise<Network>}
 */
export const fetchNetwork = async (slug) => {
  const response = await fetch(`/api/networks/${encodeURIComponent(slug)}`);
  const data = await parseJsonResponse(response);
  return validateNetwork(data);
};

/**
 * @param {string} slug
 * @param {Network} network
 * @returns {Promise<Network>}
 */
export const saveNetwork = async (slug, network) => {
  const validated = validateNetwork(network);
  const response = await fetch(`/api/networks/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validated),
  });
  const data = await parseJsonResponse(response);
  return validateNetwork(data);
};
