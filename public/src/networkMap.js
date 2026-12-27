import { escapeHtml, formatNumber } from './utils.js';
import { TRAIN_COLORS } from './graph.js';

/** @typedef {import('./types.js').GraphResult} GraphResult */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').Section} Section */
/** @typedef {import('./types.js').Station} Station */

/** @typedef {{ label: string, color: string }} NetworkLine */
/** @typedef {{ key: string, label: string, color: string, stations: Station[], sections: Section[] }} LineRow */

const UNLABELED_KEY = '__unlabeled__';
const UNLABELED_LABEL = 'Unassigned';
const UNLABELED_COLOR = '#8b97a9';
const MAP_WIDTH = 920;
const MAP_MIN_WIDTH = 620;
const NODE_RADIUS = 5.5;
const ROW_GAP = 58;

/** @param {Station | Section} item @returns {string[]} */
const itemLines = (item) => (
  Array.isArray(item.lines) ? [...new Set(item.lines.filter((line) => typeof line === 'string' && line.length > 0))] : []
);

/**
 * Map every line label referenced by the network to a stable color.
 * @param {Network} network
 * @returns {Map<string, string>}
 */
const createLineColors = (network) => {
  /** @type {Map<string, string>} */
  const colors = new Map();
  /** @param {string} label */
  const register = (label) => {
    if (colors.has(label)) return;
    colors.set(label, TRAIN_COLORS[colors.size % TRAIN_COLORS.length]);
  };
  network.stations.forEach((station) => itemLines(station).forEach(register));
  network.sections.forEach((section) => itemLines(section).forEach(register));
  return colors;
};

/**
 * Lines present in the network in first-seen order.
 * @param {Network} network
 * @returns {NetworkLine[]}
 */
export const getNetworkLines = (network) => {
  const colors = createLineColors(network);
  return [...colors].map(([label, color]) => ({ label, color }));
};

/**
 * Determine which line row each section belongs to. An unlabeled section is
 * assigned to a line when both of its endpoint stations share that line.
 * @param {Network} network
 * @param {Map<string, string>} lineColors
 * @returns {Map<string, Section[]>}
 */
const sectionsByLine = (network, lineColors) => {
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  /** @type {Map<string, Section[]>} */
  const result = new Map();
  for (const section of network.sections) {
    const declaredLines = itemLines(section).filter((line) => lineColors.has(line));
    const from = stationById.get(section.fromStationId);
    const to = stationById.get(section.toStationId);
    const sharedLines = from && to
      ? itemLines(from).filter((line) => itemLines(to).includes(line) && lineColors.has(line))
      : [];
    const keys = declaredLines.length > 0
      ? declaredLines
      : sharedLines.length > 0
        ? sharedLines
        : [UNLABELED_KEY];
    for (const key of keys) {
      const entries = result.get(key) ?? [];
      entries.push(section);
      result.set(key, entries);
    }
  }
  return result;
};

/**
 * Order a row by walking its connected sections, keeping linear routes in
 * sequence and using breadth-first order for branches and disconnected pieces.
 * @param {Station[]} stations
 * @param {Section[]} sections
 * @returns {Station[]}
 */
const orderLineStations = (stations, sections) => {
  const stationById = new Map(stations.map((station) => [station.id, station]));
  const originalIndex = new Map(stations.map((station, index) => [station.id, index]));
  /** @type {Map<string, Set<string>>} */
  const adjacency = new Map(stations.map((station) => [station.id, new Set()]));
  for (const section of sections) {
    const from = adjacency.get(section.fromStationId);
    const to = adjacency.get(section.toStationId);
    if (!from || !to) continue;
    from.add(section.toStationId);
    to.add(section.fromStationId);
  }

  /** @type {Station[]} */
  const ordered = [];
  const seen = new Set();
  while (seen.size < stations.length) {
    const startStation = stations
      .filter((station) => !seen.has(station.id))
      .sort((left, right) => {
        const leftDegree = adjacency.get(left.id)?.size ?? 0;
        const rightDegree = adjacency.get(right.id)?.size ?? 0;
        const leftIsEnd = leftDegree <= 1 ? 0 : 1;
        const rightIsEnd = rightDegree <= 1 ? 0 : 1;
        return leftIsEnd - rightIsEnd
          || (originalIndex.get(left.id) ?? 0) - (originalIndex.get(right.id) ?? 0);
      })[0];
    if (!startStation) break;

    const queue = [startStation.id];
    seen.add(startStation.id);
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const stationId = queue[cursor];
      if (!stationId) continue;
      const station = stationById.get(stationId);
      if (station) ordered.push(station);
      const neighbors = [...(adjacency.get(stationId) ?? [])]
        .filter((neighbor) => !seen.has(neighbor))
        .sort((left, right) => (
          (originalIndex.get(left) ?? 0) - (originalIndex.get(right) ?? 0)
        ));
      for (const neighbor of neighbors) {
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
  }
  return ordered;
};

/**
 * Build one ordered row per line, duplicating interchange stations between rows.
 * @param {Network} network
 * @param {Map<string, string>} lineColors
 * @returns {LineRow[]}
 */
const buildLineRows = (network, lineColors) => {
  const sections = sectionsByLine(network, lineColors);
  const stationMembership = new Map(network.stations.map((station) => [
    station.id,
    new Set(itemLines(station).filter((line) => lineColors.has(line))),
  ]));
  for (const station of network.stations) {
    if ((stationMembership.get(station.id)?.size ?? 0) === 0) {
      stationMembership.get(station.id)?.add(UNLABELED_KEY);
    }
  }
  for (const [key, lineSections] of sections) {
    for (const section of lineSections) {
      stationMembership.get(section.fromStationId)?.add(key);
      stationMembership.get(section.toStationId)?.add(key);
    }
  }

  const keys = [...lineColors.keys()];
  if ([...stationMembership.values()].some((membership) => membership.has(UNLABELED_KEY))) {
    keys.push(UNLABELED_KEY);
  }
  keys.sort((left, right) => {
    if (left === UNLABELED_KEY) return 1;
    if (right === UNLABELED_KEY) return -1;
    return left.localeCompare(right, undefined, { numeric: true });
  });

  return keys.flatMap((key) => {
    const members = network.stations.filter((station) => stationMembership.get(station.id)?.has(key));
    if (members.length === 0) return [];
    const memberIds = new Set(members.map((station) => station.id));
    const rowSections = (sections.get(key) ?? []).filter((section) => (
      memberIds.has(section.fromStationId) && memberIds.has(section.toStationId)
    ));
    return [{
      key,
      label: key === UNLABELED_KEY ? UNLABELED_LABEL : key,
      color: lineColors.get(key) ?? UNLABELED_COLOR,
      stations: orderLineStations(members, rowSections),
      sections: rowSections,
    }];
  });
};

/**
 * Build a compact schematic map with one station row per line.
 * @param {Network} network
 * @returns {GraphResult}
 */
export const buildNetworkMap = (network) => {
  const lineColors = createLineColors(network);
  const rows = buildLineRows(network, lineColors);
  if (rows.length === 0) {
    return {
      width: MAP_MIN_WIDTH,
      height: 220,
      viewBox: `0 0 ${MAP_MIN_WIDTH} 220`,
      markup: `<rect x="0" y="0" width="${MAP_MIN_WIDTH}" height="220" fill="#fff"/>`,
    };
  }

  const width = Math.max(MAP_MIN_WIDTH, MAP_WIDTH);
  const rowTop = 48;
  const height = Math.max(220, rowTop + ((rows.length - 1) * ROW_GAP) + 52);
  const plotLeft = 104;
  const plotRight = width - 28;
  const plotWidth = plotRight - plotLeft;
  /** @type {Map<string, { x: number, y: number, station: Station, rowIndex: number }>} */
  const nodeByRowAndStation = new Map();
  /** @type {Map<string, { x: number, y: number, station: Station, rowIndex: number }[]>} */
  const positionsByStation = new Map();

  rows.forEach((row, rowIndex) => {
    const y = rowTop + (rowIndex * ROW_GAP);
    row.stations.forEach((station, stationIndex) => {
      const x = row.stations.length < 2
        ? (plotLeft + plotRight) / 2
        : plotLeft + ((stationIndex / (row.stations.length - 1)) * plotWidth);
      const positioned = { x, y, station, rowIndex };
      nodeByRowAndStation.set(`${row.key}\u0000${station.id}`, positioned);
      const stationPositions = positionsByStation.get(station.id) ?? [];
      stationPositions.push(positioned);
      positionsByStation.set(station.id, stationPositions);
    });
  });

  /** @type {string[]} */
  const transferMarkup = [];
  for (const positions of positionsByStation.values()) {
    if (positions.length < 2) continue;
    const sorted = [...positions].sort((left, right) => left.rowIndex - right.rowIndex);
    for (let index = 0; index < sorted.length - 1; index += 1) {
      const from = sorted[index];
      const to = sorted[index + 1];
      if (!from || !to) continue;
      const station = from.station;
      const midY = (from.y + to.y) / 2;
      const path = Math.abs(from.x - to.x) < 0.5
        ? `<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="#9aa8b9" stroke-width="2.2" stroke-linecap="round"/>`
        : `<path d="M ${from.x} ${from.y} C ${from.x} ${midY} ${to.x} ${midY} ${to.x} ${to.y}" fill="none" stroke="#9aa8b9" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
      transferMarkup.push(`<g><title>Transfer · ${escapeHtml(station.name)}</title>${path}</g>`);
    }
  }

  /** @type {string[]} */
  const sectionMarkup = [];
  rows.forEach((row) => {
    for (const section of row.sections) {
      const from = nodeByRowAndStation.get(`${row.key}\u0000${section.fromStationId}`);
      const to = nodeByRowAndStation.get(`${row.key}\u0000${section.toStationId}`);
      if (!from || !to) continue;
      const title = `${from.station.name} ↔ ${to.station.name} · ${formatNumber(section.distanceKm)} km · ${formatNumber(section.speedKmh)} km/h · ${section.tracks} tracks`;
      sectionMarkup.push(`<g><title>${escapeHtml(title)}</title><line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${row.color}" stroke-width="4" stroke-linecap="round"/></g>`);
    }
  });

  /** @type {string[]} */
  const nodeMarkup = [];
  rows.forEach((row, rowIndex) => {
    const y = rowTop + (rowIndex * ROW_GAP);
    const badgeWidth = Math.max(42, Math.ceil((row.label.length * 6.1) + 12));
    nodeMarkup.push([
      `<g><title>${row.key === UNLABELED_KEY ? 'Unassigned stations' : `Line ${escapeHtml(row.label)}`}</title>`,
      `<rect x="14" y="${y - 10}" width="${badgeWidth}" height="20" rx="5" fill="${row.color}"/>`,
      `<text x="${14 + (badgeWidth / 2)}" y="${y + 3.5}" text-anchor="middle" fill="#fff" font-family="DM Mono" font-size="10" font-weight="600">${escapeHtml(row.label)}</text>`,
      '</g>',
    ].join(''));

    row.stations.forEach((station, stationIndex) => {
      const positioned = nodeByRowAndStation.get(`${row.key}\u0000${station.id}`);
      if (!positioned) return;
      const stationLines = itemLines(station);
      const lineText = stationLines.length > 0 ? ` · ${stationLines.join(', ')}` : '';
      const title = `${station.name} · ${station.tracks} tracks${lineText}`;
      const placeAbove = stationIndex % 2 === 0;
      const labelY = placeAbove ? y - 13 : y + 22;
      nodeMarkup.push([
        `<g><title>${escapeHtml(title)}</title>`,
        `<circle cx="${positioned.x}" cy="${positioned.y}" r="${NODE_RADIUS + 2}" fill="#fff" stroke="#fff" stroke-width="4"/>`,
        `<circle cx="${positioned.x}" cy="${positioned.y}" r="${NODE_RADIUS}" fill="#fff" stroke="${row.color}" stroke-width="2.8"/>`,
        `<text x="${positioned.x}" y="${labelY}" text-anchor="middle" fill="#435166" stroke="#fff" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke" font-family="Manrope" font-size="10.5" font-weight="600">${escapeHtml(station.name)}</text>`,
        '</g>',
      ].join(''));
    });
  });

  return {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    markup: [
      `<rect x="0" y="0" width="${width}" height="${height}" fill="#fff"/>`,
      ...transferMarkup,
      ...sectionMarkup,
      ...nodeMarkup,
    ].join(''),
  };
};
