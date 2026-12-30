import http from 'node:http';
import { access, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateNetwork } from './public/src/schema.js';
import { slugify } from './public/src/utils.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('./public/src/types.js').Network} Network */
/** @typedef {import('./public/src/types.js').NetworkSummary} NetworkSummary */
/** @typedef {Error & { code?: string, statusCode?: number }} CodedError */

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const NETWORKS_DIR = path.join(ROOT_DIR, 'networks');
const PORT = Number(process.env.PORT) || 3000;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_NETWORK_NAME_LENGTH = 100;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NO_STORE = 'no-store';

/** @type {Readonly<Record<string, string>>} */
const MIME_TYPES = Object.freeze({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
});

/**
 * @param {unknown} error
 * @returns {error is CodedError}
 */
const isCodedError = (error) => error instanceof Error;

/**
 * @param {ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
const sendJson = (response, status, payload) => {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': NO_STORE });
  response.end(JSON.stringify(payload));
};

/**
 * @param {ServerResponse} response
 * @param {number} status
 * @param {string} text
 */
const sendText = (response, status, text) => {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(text);
};

/**
 * @param {IncomingMessage} request
 * @returns {Promise<string>}
 */
const readRequestBody = async (request) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      /** @type {CodedError} */
      const error = new RangeError('Request body too large');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

/**
 * @param {string} message
 * @param {number} statusCode
 * @returns {CodedError}
 */
const httpError = (message, statusCode) => {
  /** @type {CodedError} */
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

/**
 * @param {string} slug
 * @returns {string | null}
 */
const getNetworkFile = (slug) => (
  SLUG_PATTERN.test(slug) ? path.join(NETWORKS_DIR, `${slug}.json`) : null
);

/**
 * @param {string} file
 * @returns {Promise<boolean>}
 */
const fileExists = async (file) => {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (isCodedError(error) && error.code === 'ENOENT') return false;
    throw error;
  }
};

/**
 * @param {IncomingMessage} request
 * @returns {Promise<unknown>}
 */
const readJsonBody = async (request) => {
  const raw = await readRequestBody(request);
  try {
    return JSON.parse(raw);
  } catch {
    throw httpError('Request body must be valid JSON', 400);
  }
};

/**
 * @param {unknown} value
 * @returns {Network}
 */
const parseNetwork = (value) => {
  try {
    return validateNetwork(value);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw httpError(error.message, 400);
  }
};

/**
 * @param {string} slug
 * @returns {Promise<Network>}
 */
const readNetwork = async (slug) => {
  const file = getNetworkFile(slug);
  if (!file) throw httpError('Network not found', 404);
  try {
    const raw = await readFile(file, 'utf8');
    return validateNetwork(JSON.parse(raw));
  } catch (error) {
    if (isCodedError(error) && error.code === 'ENOENT') {
      throw httpError('Network not found', 404);
    }
    throw error;
  }
};

/**
 * @param {string} slug
 * @param {Network} network
 * @returns {Promise<void>}
 */
const writeNetwork = async (slug, network) => {
  const file = getNetworkFile(slug);
  if (!file) throw httpError('Invalid network address', 400);
  await mkdir(NETWORKS_DIR, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(network, null, 2)}\n`, 'utf8');
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
};

/**
 * @param {string} slug
 * @param {Network} network
 * @returns {NetworkSummary}
 */
const summarizeNetwork = (slug, network) => ({
  slug,
  name: network.name,
  stationCount: network.stations.length,
  sectionCount: network.sections.length,
  trainGroupCount: network.trainGroups.length,
});

/** @returns {Promise<NetworkSummary[]>} */
const listNetworks = async () => {
  let entries;
  try {
    entries = await readdir(NETWORKS_DIR);
  } catch (error) {
    if (isCodedError(error) && error.code === 'ENOENT') return [];
    throw error;
  }
  const slugs = entries
    .filter((entry) => entry.endsWith('.json'))
    .map((entry) => entry.slice(0, -'.json'.length))
    .filter((slug) => SLUG_PATTERN.test(slug));
  const summaries = await Promise.all(slugs.map(async (slug) => (
    summarizeNetwork(slug, await readNetwork(slug))
  )));
  return summaries.sort((left, right) => (
    left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
    || left.slug.localeCompare(right.slug)
  ));
};

/**
 * @param {unknown} value
 * @returns {{ name: string, slug: string }}
 */
const parseNetworkName = (value) => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw httpError('Network name is required', 400);
  if (name.length > MAX_NETWORK_NAME_LENGTH) {
    throw httpError(`Network name must be at most ${MAX_NETWORK_NAME_LENGTH} characters`, 400);
  }
  const slug = slugify(name);
  if (!slug) throw httpError('Network name must include at least one letter or number', 400);
  if (!getNetworkFile(slug)) throw httpError('Invalid network name', 400);
  return { name, slug };
};

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 * @param {string} pathname
 * @returns {Promise<void>}
 */
const handleApiRequest = async (request, response, pathname) => {
  if (pathname === '/api/networks') {
    if (request.method === 'GET') {
      return sendJson(response, 200, await listNetworks());
    }

    if (request.method === 'POST') {
      const body = await readJsonBody(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw httpError('Request body must be an object', 400);
      }
      const payload = /** @type {Record<string, unknown>} */ (body);
      const { name, slug } = parseNetworkName(payload.name);
      const file = getNetworkFile(slug);
      if (!file) throw httpError('Invalid network name', 400);
      if (await fileExists(file)) {
        throw httpError('A network with that name already exists', 409);
      }

      let network;
      if (payload.duplicateFrom !== undefined) {
        if (typeof payload.duplicateFrom !== 'string') {
          throw httpError('duplicateFrom must be a network id', 400);
        }
        const source = await readNetwork(payload.duplicateFrom);
        network = parseNetwork({ ...source, name });
      } else {
        network = parseNetwork({ name, stations: [], sections: [], trainGroups: [] });
      }
      await writeNetwork(slug, network);
      return sendJson(response, 201, summarizeNetwork(slug, network));
    }

    return sendJson(response, 405, { error: `Method ${request.method} not allowed` });
  }

  const networkMatch = pathname.match(/^\/api\/networks\/([^/]+)$/);
  if (networkMatch) {
    const slug = networkMatch[1];
    if (request.method === 'GET') {
      return sendJson(response, 200, await readNetwork(slug));
    }

    if (request.method === 'PUT') {
      const file = getNetworkFile(slug);
      if (!file) throw httpError('Network not found', 404);
      if (!(await fileExists(file))) throw httpError('Network not found', 404);
      const network = parseNetwork(await readJsonBody(request));
      await writeNetwork(slug, network);
      return sendJson(response, 200, network);
    }

    if (request.method === 'PATCH') {
      const source = await readNetwork(slug);
      const body = await readJsonBody(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw httpError('Request body must be an object', 400);
      }
      const payload = /** @type {Record<string, unknown>} */ (body);
      const { name, slug: nextSlug } = parseNetworkName(payload.name);
      const nextFile = getNetworkFile(nextSlug);
      const oldFile = getNetworkFile(slug);
      if (!nextFile || !oldFile) throw httpError('Network not found', 404);
      if (nextSlug !== slug && await fileExists(nextFile)) {
        throw httpError('A network with that name already exists', 409);
      }
      const update = parseNetwork({ ...source, name });
      await writeNetwork(nextSlug, update);
      if (nextSlug !== slug) {
        try {
          await unlink(oldFile);
        } catch (error) {
          await unlink(nextFile).catch(() => {});
          throw error;
        }
      }
      return sendJson(response, 200, summarizeNetwork(nextSlug, update));
    }

    if (request.method === 'DELETE') {
      const file = getNetworkFile(slug);
      if (!file || !(await fileExists(file))) throw httpError('Network not found', 404);
      await unlink(file);
      return sendJson(response, 200, { deleted: slug });
    }

    return sendJson(response, 405, { error: `Method ${request.method} not allowed` });
  }

  return sendJson(response, 404, { error: 'Endpoint not found' });
};

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 * @param {string} pathname
 * @returns {Promise<void>}
 */
const handleStaticRequest = async (request, response, pathname) => {
  if (request.method !== 'GET') return sendText(response, 405, 'Method not allowed');
  if (pathname === '/favicon.ico') {
    response.writeHead(204, { 'Cache-Control': NO_STORE });
    response.end();
    return;
  }

  const isNetworkRoute = /^\/[^/]+\/?$/.test(pathname) && path.extname(pathname) === '';
  const relativePath = pathname === '/' || isNetworkRoute
    ? 'index.html'
    : pathname.replace(/^\/+/, '');
  const resolvedPath = path.resolve(PUBLIC_DIR, relativePath);

  if (!resolvedPath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    return sendText(response, 403, 'Forbidden');
  }

  const contentType = MIME_TYPES[path.extname(resolvedPath)];
  if (!contentType) return sendText(response, 415, 'Unsupported media type');

  try {
    const content = await readFile(resolvedPath);
    response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': NO_STORE });
    response.end(content);
  } catch (error) {
    if (isCodedError(error) && error.code === 'ENOENT') return sendText(response, 404, 'Not found');
    throw error;
  }
};

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 * @returns {Promise<void>}
 */
const handleRequest = async (request, response) => {
  try {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname.startsWith('/api/')) {
      await handleApiRequest(request, response, pathname);
      return;
    }
    await handleStaticRequest(request, response, pathname);
  } catch (error) {
    if (isCodedError(error) && error.statusCode) {
      sendJson(response, error.statusCode, { error: error.message });
      return;
    }
    console.error(error);
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, 500, { error: message });
  }
};

http.createServer(handleRequest).listen(PORT, () => {
  console.log(`RailGraph running at http://localhost:${PORT}`);
});
