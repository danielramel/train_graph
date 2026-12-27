import { validateNetwork } from './schema.js';

/** @typedef {import('./types.js').Network} Network */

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

/** @returns {Promise<Network>} */
export const fetchNetwork = async () => {
  const response = await fetch('/api/network');
  const data = await parseJsonResponse(response);
  return validateNetwork(data);
};

/**
 * @param {Network} network
 * @returns {Promise<Network>}
 */
export const saveNetwork = async (network) => {
  const validated = validateNetwork(network);
  const response = await fetch('/api/network', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validated),
  });
  const data = await parseJsonResponse(response);
  return validateNetwork(data);
};
