import { escapeHtml, formatNumber } from './utils.js';
import { TRAIN_COLORS } from './graph.js';

/** @typedef {import('./types.js').GraphResult} GraphResult */
/** @typedef {import('./types.js').MapMode} MapMode */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').Section} Section */
/** @typedef {import('./types.js').Station} Station */

/** @typedef {{ label: string, color: string }} NetworkLine */
/** @typedef {{ key: string, label: string, color: string, stations: Station[], sections: Section[] }} LineRow */
/** @typedef {{ x: number, y: number, station: Station, rowIndex: number }} PositionedStation */
/** @typedef {{ duplicateIds: Set<string>, header: string, lines: string[] }} DuplicateAudit */

const UNLABELED_KEY = '__unlabeled__';
const UNLABELED_LABEL = 'Unassigned';
const UNLABELED_COLOR = '#8b97a9';
const MAP_WIDTH = 920;
const MAP_MIN_WIDTH = 620;
const NODE_RADIUS = 5.5;
const ROW_GAP = 58;
const MAX_EXACT_LINE_ROWS = 14;

/** @type {ReadonlyArray<{ id: MapMode, label: string, description: string }>} */
export const MAP_MODES = Object.freeze([
  {
    id: 'current',
    label: 'Baseline · repeated rows',
    description: 'One row per line. Shared stations are repeated in every row and sections connect every copy.',
  },
  {
    id: 'single-label',
    label: '1 · Single label',
    description: 'Shared stations keep their nodes, but the station label is drawn only on the first copy.',
  },
  {
    id: 'transfer-columns',
    label: '2 · Transfer columns',
    description: 'Copies of a shared station align vertically with one label and a dashed transfer link.',
  },
  {
    id: 'owning-edges',
    label: '3 · Owning-row edges',
    description: 'Each section is drawn only on the line rows that own it, with explicit transfer links between copies.',
  },
  {
    id: 'canonical-node',
    label: '4 · Single canonical node',
    description: 'Each station is drawn once, anchored in its first line row; sections route to that single node.',
  },
  {
    id: 'topology',
    label: '5 · Topology graph',
    description: 'A layered graph with one node per station and line-coloured edges, without line rows.',
  },
  {
    id: 'line-filter',
    label: '6 · Line filter',
    description: 'Highlight one line and dim the other rows, station copies, and sections.',
  },
  {
    id: 'duplicate-audit',
    label: '7 · Duplicate-data audit',
    description: 'Flag station records that share the same name and list them in an audit banner.',
  },
]);

/** @type {MapMode} */
export const DEFAULT_MAP_MODE = 'canonical-node';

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
 * Group station records that share the same trimmed, case-insensitive name.
 * @param {Network} network
 * @returns {{ name: string, stations: Station[] }[]}
 */
export const findDuplicateStations = (network) => {
  /** @type {Map<string, Station[]>} */
  const groups = new Map();
  for (const station of network.stations) {
    const key = station.name.trim().toLowerCase();
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(station);
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((stations) => ({ name: stations[0]?.name.trim() ?? '', stations }));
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
export const orderLineStations = (stations, sections) => {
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
 * Count how many stations each pair of line rows shares.
 * @param {string[]} keys
 * @param {Map<string, Set<string>>} stationMembership
 * @returns {number[][]}
 */
const buildSharedStationWeights = (keys, stationMembership) => {
  const keyIndex = new Map(keys.map((key, index) => [key, index]));
  const weights = keys.map(() => keys.map(() => 0));
  for (const memberships of stationMembership.values()) {
    const indexes = [...memberships]
      .map((key) => keyIndex.get(key))
      .filter((index) => index !== undefined)
      .sort((left, right) => left - right);
    for (let leftIndex = 0; leftIndex < indexes.length; leftIndex += 1) {
      const left = indexes[leftIndex];
      if (left === undefined) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < indexes.length; rightIndex += 1) {
        const right = indexes[rightIndex];
        if (right === undefined) continue;
        weights[left][right] += 1;
        weights[right][left] += 1;
      }
    }
  }
  return weights;
};

/**
 * Find the exact ordering maximizing the weight of consecutive rows.
 * @param {number[][]} weights
 * @returns {number[] | null}
 */
const solveExactLineOrder = (weights) => {
  const count = weights.length;
  const stateCount = 1 << count;
  const scores = new Int32Array(stateCount * count).fill(-1);
  const parents = new Int16Array(stateCount * count).fill(-1);
  for (let index = 0; index < count; index += 1) {
    scores[((1 << index) * count) + index] = 0;
  }
  for (let mask = 1; mask < stateCount; mask += 1) {
    for (let last = 0; last < count; last += 1) {
      if ((mask & (1 << last)) === 0) continue;
      const score = scores[(mask * count) + last];
      if (score < 0) continue;
      for (let next = 0; next < count; next += 1) {
        if ((mask & (1 << next)) !== 0) continue;
        const nextMask = mask | (1 << next);
        const candidate = score + weights[last][next];
        const position = (nextMask * count) + next;
        if (candidate > scores[position]) {
          scores[position] = candidate;
          parents[position] = last;
        }
      }
    }
  }

  const fullMask = stateCount - 1;
  let bestLast = 0;
  let bestScore = -1;
  for (let last = 0; last < count; last += 1) {
    const score = scores[(fullMask * count) + last];
    if (score > bestScore) {
      bestScore = score;
      bestLast = last;
    }
  }
  if (bestScore <= 0) return null;

  /** @type {number[]} */
  const order = [];
  let mask = fullMask;
  let last = bestLast;
  while (last !== -1 && order.length < count) {
    order.push(last);
    const parent = parents[(mask * count) + last];
    mask &= ~(1 << last);
    last = parent;
  }
  return order.reverse();
};

/**
 * Heuristic ordering for large line counts: multi-start greedy plus 2-opt.
 * @param {number[][]} weights
 * @returns {number[] | null}
 */
const solveHeuristicLineOrder = (weights) => {
  const count = weights.length;
  /** @param {number[]} order */
  const scoreOrder = (order) => {
    let score = 0;
    for (let index = 0; index < order.length - 1; index += 1) {
      score += weights[order[index]][order[index + 1]];
    }
    return score;
  };

  /** @type {number[] | null} */
  let bestOrder = null;
  let bestScore = 0;
  for (let start = 0; start < count; start += 1) {
    const visited = new Set([start]);
    const order = [start];
    let current = start;
    while (order.length < count) {
      let next = -1;
      let nextWeight = -1;
      for (let candidate = 0; candidate < count; candidate += 1) {
        if (visited.has(candidate)) continue;
        const weight = weights[current][candidate];
        if (weight > nextWeight) {
          nextWeight = weight;
          next = candidate;
        }
      }
      if (next === -1) break;
      visited.add(next);
      order.push(next);
      current = next;
    }
    const score = scoreOrder(order);
    if (score > bestScore) {
      bestScore = score;
      bestOrder = order;
    }
  }
  if (!bestOrder) return null;

  /** @type {number[]} */
  const order = bestOrder;
  let improved = true;
  while (improved) {
    improved = false;
    for (let from = 0; from < count - 1 && !improved; from += 1) {
      for (let to = from + 1; to < count; to += 1) {
        const before = (from > 0 ? weights[order[from - 1]][order[from]] : 0)
          + (to < count - 1 ? weights[order[to]][order[to + 1]] : 0);
        const after = (from > 0 ? weights[order[from - 1]][order[to]] : 0)
          + (to < count - 1 ? weights[order[from]][order[to + 1]] : 0);
        if (after > before) {
          const segment = order.slice(from, to + 1).reverse();
          order.splice(from, segment.length, ...segment);
          improved = true;
          break;
        }
      }
    }
  }
  return order;
};

/**
 * Order line rows to maximize how many shared interchange stations sit on
 * adjacent rows. Keeps the supplied order when no rows share stations.
 * @param {string[]} keys
 * @param {Map<string, Set<string>>} stationMembership
 * @returns {string[]}
 */
export const orderLineKeys = (keys, stationMembership) => {
  if (keys.length <= 2) return [...keys];
  const weights = buildSharedStationWeights(keys, stationMembership);
  const order = keys.length <= MAX_EXACT_LINE_ROWS
    ? solveExactLineOrder(weights)
    : solveHeuristicLineOrder(weights);
  if (!order) return [...keys];
  return order.map((index) => keys[index]).filter((key) => key !== undefined);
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
    if (key === UNLABELED_KEY) continue;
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

  return orderLineKeys(keys, stationMembership).flatMap((key) => {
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

/** @returns {GraphResult} */
const emptyMap = () => ({
  width: MAP_MIN_WIDTH,
  height: 220,
  viewBox: `0 0 ${MAP_MIN_WIDTH} 220`,
  markup: `<rect x="0" y="0" width="${MAP_MIN_WIDTH}" height="220" fill="#fff"/>`,
});

/**
 * @param {LineRow[]} rows
 * @param {number} rowTop
 */
const layoutRowMap = (rows, rowTop) => {
  const width = Math.max(MAP_MIN_WIDTH, MAP_WIDTH);
  const plotLeft = 104;
  const plotRight = width - 28;
  const plotWidth = plotRight - plotLeft;
  const height = Math.max(220, rowTop + ((rows.length - 1) * ROW_GAP) + 52);
  /** @type {Map<string, PositionedStation>} */
  const nodeByRowAndStation = new Map();
  /** @type {Map<string, PositionedStation[]>} */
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

  return {
    width,
    height,
    plotLeft,
    plotRight,
    plotWidth,
    nodeByRowAndStation,
    positionsByStation,
  };
};

/**
 * @param {LineRow[]} rows
 * @returns {Map<string, string>}
 */
const buildSectionColors = (rows) => {
  /** @type {Map<string, string>} */
  const sectionColors = new Map();
  rows.forEach((row) => {
    row.sections.forEach((section) => {
      if (!sectionColors.has(section.id)) sectionColors.set(section.id, row.color);
    });
  });
  return sectionColors;
};

/**
 * @param {Network} network
 * @param {Map<string, string>} lineColors
 * @returns {Map<string, Set<string>>}
 */
const buildSectionOwners = (network, lineColors) => {
  const sectionsByKey = sectionsByLine(network, lineColors);
  /** @type {Map<string, Set<string>>} */
  const owners = new Map();
  for (const [key, sections] of sectionsByKey) {
    for (const section of sections) {
      const keys = owners.get(section.id) ?? new Set();
      keys.add(key);
      owners.set(section.id, keys);
    }
  }
  return owners;
};

/**
 * @param {Station} station
 * @returns {string}
 */
const stationTitle = (station) => {
  const stationLines = itemLines(station);
  const lineText = stationLines.length > 0 ? ` · ${stationLines.join(', ')}` : '';
  return `${station.name} · ${station.tracks} tracks${lineText}`;
};

/**
 * @param {Section} section
 * @param {Station} fromStation
 * @param {Station} toStation
 * @returns {string}
 */
const sectionTitle = (section, fromStation, toStation) => (
  `${fromStation.name} ↔ ${toStation.name} · ${formatNumber(section.distanceKm)} km · ${formatNumber(section.speedKmh)} km/h · ${section.tracks} tracks`
);

/**
 * @param {PositionedStation} from
 * @param {PositionedStation} to
 * @param {string} color
 * @param {string} title
 * @param {number | null} opacity
 */
const renderSectionLine = (from, to, color, title, opacity) => {
  const opacityAttr = opacity === null ? '' : ` opacity="${opacity}"`;
  return `<g><title>${escapeHtml(title)}</title><line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${color}" stroke-width="4" stroke-linecap="round"${opacityAttr}/></g>`;
};

/**
 * Build the row-based map with one of the presentation/layout variants.
 * @param {Network} network
 * @param {{
 *   rowTop?: number,
 *   labelAll?: boolean,
 *   alignTransfers?: boolean,
 *   transferLinks?: boolean,
 *   edgeScope?: 'all' | 'owners',
 *   canonical?: boolean,
 *   focusKey?: string | null,
 *   audit?: DuplicateAudit | null,
 * }} [options]
 * @returns {GraphResult}
 */
const renderRowMap = (network, options = {}) => {
  const lineColors = createLineColors(network);
  const rows = buildLineRows(network, lineColors);
  if (rows.length === 0) return emptyMap();

  const rowTop = options.rowTop ?? 48;
  const layout = layoutRowMap(rows, rowTop);
  if (options.alignTransfers) {
    for (const positions of layout.positionsByStation.values()) {
      if (positions.length < 2) continue;
      const averageX = positions.reduce((sum, position) => sum + position.x, 0) / positions.length;
      const x = Math.min(layout.plotRight, Math.max(layout.plotLeft, averageX));
      positions.forEach((position) => {
        position.x = x;
      });
    }
  }

  const sectionColors = buildSectionColors(rows);
  const sectionOwners = buildSectionOwners(network, lineColors);
  const canonical = options.canonical ?? false;
  /** @type {Map<string, string>} */
  const anchorRowByStation = new Map();
  rows.forEach((row) => {
    row.stations.forEach((station) => {
      if (!anchorRowByStation.has(station.id)) {
        anchorRowByStation.set(station.id, row.key);
      }
    });
  });
  /** @param {string} stationId @returns {PositionedStation | null} */
  const canonicalPosition = (stationId) => {
    const rowKey = anchorRowByStation.get(stationId);
    if (!rowKey) return null;
    return layout.nodeByRowAndStation.get(`${rowKey}\u0000${stationId}`) ?? null;
  };

  /** @type {string[]} */
  const sectionMarkup = [];
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  for (const section of network.sections) {
    const fromStation = stationById.get(section.fromStationId);
    const toStation = stationById.get(section.toStationId);
    if (!fromStation || !toStation) continue;
    const color = sectionColors.get(section.id) ?? UNLABELED_COLOR;
    const title = sectionTitle(section, fromStation, toStation);
    const ownerKeys = sectionOwners.get(section.id);

    if (canonical) {
      const from = canonicalPosition(section.fromStationId);
      const to = canonicalPosition(section.toStationId);
      if (!from || !to || from === to) continue;
      sectionMarkup.push(renderSectionLine(from, to, color, title, null));
      continue;
    }

    const fromPositions = layout.positionsByStation.get(section.fromStationId) ?? [];
    const toPositions = layout.positionsByStation.get(section.toStationId) ?? [];
    /** @type {{ from: PositionedStation, to: PositionedStation, rowKey: string | null }[]} */
    const pairs = [];

    if (options.edgeScope === 'owners' || options.focusKey) {
      for (const rowKey of ownerKeys ?? []) {
        const from = layout.nodeByRowAndStation.get(`${rowKey}\u0000${section.fromStationId}`);
        const to = layout.nodeByRowAndStation.get(`${rowKey}\u0000${section.toStationId}`);
        if (from && to && from !== to) pairs.push({ from, to, rowKey });
      }
    }
    if (pairs.length === 0) {
      for (const from of fromPositions) {
        for (const to of toPositions) {
          if (from === to) continue;
          pairs.push({ from, to, rowKey: null });
        }
      }
    }

    for (const pair of pairs) {
      let opacity = null;
      if (options.focusKey) {
        const active = ownerKeys?.has(options.focusKey) ?? false;
        opacity = active ? null : 0.14;
      }
      sectionMarkup.push(renderSectionLine(pair.from, pair.to, color, title, opacity));
    }
  }

  if (options.transferLinks && !canonical) {
    for (const positions of layout.positionsByStation.values()) {
      if (positions.length < 2) continue;
      const sorted = [...positions].sort((left, right) => left.rowIndex - right.rowIndex);
      const station = sorted[0]?.station;
      if (!station) continue;
      for (let index = 1; index < sorted.length; index += 1) {
        const previous = sorted[index - 1];
        const current = sorted[index];
        if (!previous || !current) continue;
        sectionMarkup.push(`<g><title>Transfer: ${escapeHtml(station.name)}</title><line x1="${previous.x}" y1="${previous.y}" x2="${current.x}" y2="${current.y}" stroke="#8b97a9" stroke-width="2" stroke-dasharray="4 4"/></g>`);
      }
    }
  }

  /** @type {string[]} */
  const auditMarkup = [];
  if (options.audit) {
    const { header, lines } = options.audit;
    auditMarkup.push(`<rect x="12" y="6" width="${layout.width - 24}" height="${rowTop - 16}" rx="6" fill="#f4f7fa"/>`);
    auditMarkup.push(`<text x="22" y="19" fill="#435166" font-family="Manrope" font-size="11" font-weight="700">${escapeHtml(header)}</text>`);
    lines.forEach((line, index) => {
      auditMarkup.push(`<text x="22" y="${35 + (index * 16)}" fill="#647186" font-family="DM Mono" font-size="10">${escapeHtml(line)}</text>`);
    });
  }

  /** @type {string[]} */
  const nodeMarkup = [];
  /** @type {Set<string>} */
  const labeledStations = new Set();
  rows.forEach((row, rowIndex) => {
    const y = rowTop + (rowIndex * ROW_GAP);
    const badgeWidth = Math.max(42, Math.ceil((row.label.length * 6.1) + 12));
    const inactiveRow = Boolean(options.focusKey) && row.key !== options.focusKey;
    const rowOpacityAttr = inactiveRow ? ' opacity="0.25"' : '';
    nodeMarkup.push([
      `<g${rowOpacityAttr}><title>${row.key === UNLABELED_KEY ? 'Unassigned stations' : `Line ${escapeHtml(row.label)}`}</title>`,
      `<rect x="14" y="${y - 10}" width="${badgeWidth}" height="20" rx="5" fill="${row.color}"/>`,
      `<text x="${14 + (badgeWidth / 2)}" y="${y + 3.5}" text-anchor="middle" fill="#fff" font-family="DM Mono" font-size="10" font-weight="600">${escapeHtml(row.label)}</text>`,
      '</g>',
    ].join(''));

    row.stations.forEach((station, stationIndex) => {
      if (canonical && anchorRowByStation.get(station.id) !== row.key) return;
      const positioned = layout.nodeByRowAndStation.get(`${row.key}\u0000${station.id}`);
      if (!positioned) return;
      const isDuplicate = options.audit?.duplicateIds.has(station.id) ?? false;
      const title = `${stationTitle(station)}${isDuplicate ? ' · duplicate station name' : ''}`;
      const strokeColor = isDuplicate ? '#c94b4b' : row.color;
      const strokeWidth = isDuplicate ? 3.4 : 2.8;
      const showLabel = canonical || options.labelAll !== false || !labeledStations.has(station.id);
      if (showLabel) labeledStations.add(station.id);
      const placeAbove = stationIndex % 2 === 0;
      const labelY = placeAbove ? y - 13 : y + 22;
      const inactiveNode = Boolean(options.focusKey) && row.key !== options.focusKey;
      const nodeOpacityAttr = inactiveNode ? ' opacity="0.25"' : '';
      const labelMarkup = showLabel
        ? `<text x="${positioned.x}" y="${labelY}" text-anchor="middle" fill="#435166" stroke="#fff" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke" font-family="Manrope" font-size="10.5" font-weight="600">${escapeHtml(station.name)}</text>`
        : '';
      nodeMarkup.push([
        `<g${nodeOpacityAttr}><title>${escapeHtml(title)}</title>`,
        `<circle cx="${positioned.x}" cy="${positioned.y}" r="${NODE_RADIUS + 2}" fill="#fff" stroke="#fff" stroke-width="4"/>`,
        `<circle cx="${positioned.x}" cy="${positioned.y}" r="${NODE_RADIUS}" fill="#fff" stroke="${strokeColor}" stroke-width="${strokeWidth}"/>`,
        labelMarkup,
        '</g>',
      ].join(''));
    });
  });

  return {
    width: layout.width,
    height: layout.height,
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    markup: [
      `<rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="#fff"/>`,
      ...auditMarkup,
      ...sectionMarkup,
      ...nodeMarkup,
    ].join(''),
  };
};

/**
 * @param {Network} network
 * @param {string} focusLine
 * @returns {GraphResult}
 */
const buildLineFilterMap = (network, focusLine) => {
  const lineColors = createLineColors(network);
  const focusKey = lineColors.has(focusLine)
    ? focusLine
    : [...lineColors.keys()][0] ?? UNLABELED_KEY;
  return renderRowMap(network, { focusKey });
};

/**
 * @param {Network} network
 * @returns {GraphResult}
 */
const buildDuplicateAuditMap = (network) => {
  const groups = findDuplicateStations(network);
  const duplicateIds = new Set(groups.flatMap((group) => group.stations.map((station) => station.id)));
  const lines = groups.length === 0
    ? ['No duplicate station names found.']
    : groups.map((group) => (
      `"${group.name}" × ${group.stations.length} (${group.stations.map((station) => station.id).join(', ')})`
    ));
  const header = `Duplicate station audit · ${groups.length} duplicate name group${groups.length === 1 ? '' : 's'}`;
  return renderRowMap(network, {
    rowTop: 48 + (lines.length * 16),
    audit: { duplicateIds, header, lines },
  });
};

/**
 * @param {Network} network
 * @returns {GraphResult}
 */
const buildTopologyMap = (network) => {
  const lineColors = createLineColors(network);
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  const originalIndex = new Map(network.stations.map((station, index) => [station.id, index]));
  /** @type {Map<string, Set<string>>} */
  const adjacency = new Map(network.stations.map((station) => [station.id, new Set()]));
  for (const section of network.sections) {
    const from = adjacency.get(section.fromStationId);
    const to = adjacency.get(section.toStationId);
    if (!from || !to) continue;
    from.add(section.toStationId);
    to.add(section.fromStationId);
  }

  /** @type {Map<string, number>} */
  const levels = new Map();
  while (levels.size < network.stations.length) {
    const unvisited = network.stations.filter((station) => !levels.has(station.id));
    const start = [...unvisited].sort((left, right) => (
      (adjacency.get(right.id)?.size ?? 0) - (adjacency.get(left.id)?.size ?? 0)
      || (originalIndex.get(left.id) ?? 0) - (originalIndex.get(right.id) ?? 0)
    ))[0];
    if (!start) break;
    levels.set(start.id, 0);
    const queue = [start.id];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const stationId = queue[cursor];
      if (!stationId) continue;
      const currentLevel = levels.get(stationId) ?? 0;
      const neighbors = [...(adjacency.get(stationId) ?? [])]
        .filter((neighborId) => !levels.has(neighborId))
        .sort((left, right) => (originalIndex.get(left) ?? 0) - (originalIndex.get(right) ?? 0));
      for (const neighborId of neighbors) {
        levels.set(neighborId, currentLevel + 1);
        queue.push(neighborId);
      }
    }
  }

  /** @type {Map<number, Station[]>} */
  const stationsByLevel = new Map();
  for (const station of network.stations) {
    const level = levels.get(station.id) ?? 0;
    const group = stationsByLevel.get(level) ?? [];
    group.push(station);
    stationsByLevel.set(level, group);
  }
  const levelKeys = [...stationsByLevel.keys()].sort((left, right) => left - right);
  const maxLevel = levelKeys[levelKeys.length - 1] ?? 0;
  const levelCount = maxLevel + 1;
  const maxPerLevel = Math.max(
    1,
    ...[...stationsByLevel.values()].map((group) => group.length),
  );
  const width = Math.max(MAP_MIN_WIDTH, MAP_WIDTH);
  const plotLeft = 96;
  const plotRight = width - 48;
  const plotTop = 46;
  const perLevelHeight = 64;
  const height = Math.max(240, plotTop + (maxPerLevel * perLevelHeight) + 28);
  /** @type {Map<string, PositionedStation>} */
  const positions = new Map();
  for (const level of levelKeys) {
    const group = stationsByLevel.get(level) ?? [];
    const x = levelCount <= 1
      ? (plotLeft + plotRight) / 2
      : plotLeft + ((level / (levelCount - 1)) * (plotRight - plotLeft));
    const usableHeight = height - plotTop - 28;
    group.forEach((station, index) => {
      const y = plotTop + (((index + 0.5) / group.length) * usableHeight);
      positions.set(station.id, { x, y, station, rowIndex: level });
    });
  }

  /** @param {Section} section @returns {string} */
  const sectionColor = (section) => {
    const declared = itemLines(section).filter((line) => lineColors.has(line));
    if (declared.length > 0) return lineColors.get(declared[0] ?? '') ?? UNLABELED_COLOR;
    const from = stationById.get(section.fromStationId);
    const to = stationById.get(section.toStationId);
    const shared = from && to
      ? itemLines(from).filter((line) => itemLines(to).includes(line) && lineColors.has(line))
      : [];
    if (shared.length > 0) return lineColors.get(shared[0] ?? '') ?? UNLABELED_COLOR;
    return UNLABELED_COLOR;
  };

  /** @type {string[]} */
  const sectionMarkup = [];
  for (const section of network.sections) {
    const fromStation = stationById.get(section.fromStationId);
    const toStation = stationById.get(section.toStationId);
    const from = positions.get(section.fromStationId);
    const to = positions.get(section.toStationId);
    if (!fromStation || !toStation || !from || !to || from === to) continue;
    const color = sectionColor(section);
    const title = sectionTitle(section, fromStation, toStation);
    sectionMarkup.push(`<g><title>${escapeHtml(title)}</title><line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${color}" stroke-width="3.5" stroke-linecap="round"/></g>`);
  }

  /** @type {string[]} */
  const nodeMarkup = [];
  for (const station of network.stations) {
    const positioned = positions.get(station.id);
    if (!positioned) continue;
    const stationLines = itemLines(station).filter((line) => lineColors.has(line));
    const color = stationLines.length > 0
      ? lineColors.get(stationLines[0] ?? '') ?? UNLABELED_COLOR
      : UNLABELED_COLOR;
    nodeMarkup.push([
      `<g><title>${escapeHtml(stationTitle(station))}</title>`,
      `<circle cx="${positioned.x}" cy="${positioned.y}" r="${NODE_RADIUS + 3}" fill="#fff" stroke="#fff" stroke-width="4"/>`,
      `<circle cx="${positioned.x}" cy="${positioned.y}" r="${NODE_RADIUS + 1}" fill="#fff" stroke="${color}" stroke-width="2.8"/>`,
      `<text x="${positioned.x}" y="${positioned.y + 20}" text-anchor="middle" fill="#435166" stroke="#fff" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke" font-family="Manrope" font-size="10.5" font-weight="600">${escapeHtml(station.name)}</text>`,
      '</g>',
    ].join(''));
  }

  return {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    markup: [
      `<rect x="0" y="0" width="${width}" height="${height}" fill="#fff"/>`,
      ...sectionMarkup,
      ...nodeMarkup,
    ].join(''),
  };
};

/**
 * Build a schematic network map. The default mode keeps one station row per
 * line; other modes visualise alternatives for handling duplicated stations.
 * @param {Network} network
 * @param {{ mode?: MapMode, focusLine?: string }} [options]
 * @returns {GraphResult}
 */
export const buildNetworkMap = (network, options = {}) => {
  if (network.stations.length === 0) return emptyMap();
  switch (options.mode ?? DEFAULT_MAP_MODE) {
    case 'single-label':
      return renderRowMap(network, { labelAll: false });
    case 'transfer-columns':
      return renderRowMap(network, {
        labelAll: false,
        alignTransfers: true,
        transferLinks: true,
      });
    case 'owning-edges':
      return renderRowMap(network, { edgeScope: 'owners', transferLinks: true });
    case 'canonical-node':
      return renderRowMap(network, { canonical: true });
    case 'topology':
      return buildTopologyMap(network);
    case 'line-filter':
      return buildLineFilterMap(network, options.focusLine ?? '');
    case 'duplicate-audit':
      return buildDuplicateAuditMap(network);
    default:
      return renderRowMap(network, {});
  }
};
