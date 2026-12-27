import { escapeHtml, formatNumber } from './utils.js';
import { TRAIN_COLORS } from './graph.js';

/** @typedef {import('./types.js').GraphResult} GraphResult */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').Section} Section */
/** @typedef {import('./types.js').Station} Station */

/**
 * @typedef {object} NetworkLine
 * @property {string} label
 * @property {string} color
 */

/**
 * A linear route extracted from the sections that share a line label.
 * @typedef {object} StripRoute
 * @property {string | null} label
 * @property {string} color
 * @property {string[]} stations
 * @property {Map<string, Section[]>} edges
 */

/**
 * A short unlabeled section that directly joins two stations already served by
 * labeled routes. It is drawn as a link between rows instead of as its own row.
 * @typedef {object} StripLink
 * @property {string} fromStationId
 * @property {string} toStationId
 * @property {Section[]} sections
 */

/**
 * @typedef {object} RouteOccurrence
 * @property {number} routeIndex
 * @property {number} index
 */

/**
 * @typedef {object} RouteComponent
 * @property {number[]} routeIndexes
 * @property {number} min
 * @property {number} max
 * @property {number} span
 */

/**
 * @typedef {object} RouteEvaluation
 * @property {number[]} offsets
 * @property {RouteComponent[]} components
 * @property {number} maxSpan
 * @property {number} sumSpan
 * @property {number} misalign
 */

/**
 * @typedef {object} StripLayout
 * @property {boolean[]} reversed
 * @property {number[]} offsets
 * @property {number} contentSpanUnits
 * @property {Map<string, RouteOccurrence[]>} occurrences
 * @property {RouteComponent[]} components
 */

/**
 * @typedef {object} AdjacencyEntry
 * @property {string} stationId
 * @property {Section} section
 */

/**
 * @typedef {object} MapNode
 * @property {Station} station
 * @property {number} x
 * @property {number} y
 * @property {number} componentIndex
 * @property {'above' | 'below' | 'right'} labelPlacement
 */

const UNLABELED_KEY = '__unlabeled__';
const UNLABELED_COLOR = '#8b97a9';

const MAP_DIMENSIONS = Object.freeze({
  minWidth: 720,
  maxPlotWidth: 700,
  minStationSpacing: 26,
  maxStationSpacing: 48,
  labelFontSize: 11.5,
  labelAngleDegrees: 32,
  labelOffset: 15,
  rowClearance: 14,
  margin: Object.freeze({ top: 40, bottom: 22 }),
  stationRadius: 4.2,
  interchangeRadius: 5.3,
});

const FALLBACK_DIMENSIONS = Object.freeze({
  margin: Object.freeze({ top: 46, right: 48, bottom: 38, left: 48 }),
  minWidth: 720,
  stationSpacing: 84,
  chainRowHeight: 152,
  columnSpacing: 112,
  branchRowSpacing: 48,
  minRowHeight: 152,
  nodeRadius: 5.5,
});

/** @param {Station | Section} item @returns {string | null} */
const primaryLine = (item) => (
  Array.isArray(item.lines) && item.lines.length > 0 ? item.lines[0] : null
);

/**
 * Map every line label referenced by the network to a stable color.
 * @param {Network} network
 * @returns {Map<string, string>}
 */
const createLineColors = (network) => {
  /** @type {Map<string, string>} */
  const colors = new Map();
  /** @param {string | null} label */
  const register = (label) => {
    if (!label || colors.has(label)) return;
    colors.set(label, TRAIN_COLORS[colors.size % TRAIN_COLORS.length]);
  };
  network.stations.forEach((station) => register(primaryLine(station)));
  network.sections.forEach((section) => register(primaryLine(section)));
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
 * @param {string} fromId
 * @param {string} toId
 * @returns {string}
 */
const pairKey = (fromId, toId) => (
  fromId < toId ? `${fromId}\u0000${toId}` : `${toId}\u0000${fromId}`
);

/**
 * @param {StripRoute} route
 * @param {number} index
 * @param {boolean} reversed
 * @returns {number}
 */
const stepFor = (route, index, reversed) => (
  reversed ? route.stations.length - 1 - index : index
);

/**
 * Split the network into linear chains, one per line label (or connected
 * unlabeled run). Short unlabeled connectors between two existing routes are
 * returned as links. Returns null when a label forms a branch or cycle so the
 * caller can fall back to the layered layout.
 * @param {Network} network
 * @param {Map<string, string>} lineColors
 * @returns {{ routes: StripRoute[], links: StripLink[] } | null}
 */
const buildStripRoutes = (network, lineColors) => {
  const stationIds = new Set(network.stations.map((station) => station.id));
  /** @type {Map<string, Section[]>} */
  const groups = new Map();
  for (const section of network.sections) {
    if (!stationIds.has(section.fromStationId) || !stationIds.has(section.toStationId)) continue;
    const label = primaryLine(section);
    const key = label ?? UNLABELED_KEY;
    const list = groups.get(key) ?? [];
    list.push(section);
    groups.set(key, list);
  }

  /** @type {StripRoute[]} */
  const candidateRoutes = [];
  /** @type {Set<string>} */
  const included = new Set();

  for (const [key, sections] of groups) {
    const label = key === UNLABELED_KEY ? null : key;
    /** @type {Map<string, Set<string>>} */
    const adjacency = new Map();
    /** @type {Map<string, Section[]>} */
    const edgeSections = new Map();
    for (const section of sections) {
      const from = section.fromStationId;
      const to = section.toStationId;
      const fromNeighbors = adjacency.get(from) ?? new Set();
      fromNeighbors.add(to);
      adjacency.set(from, fromNeighbors);
      const toNeighbors = adjacency.get(to) ?? new Set();
      toNeighbors.add(from);
      adjacency.set(to, toNeighbors);
      const edgeKey = pairKey(from, to);
      const edgeList = edgeSections.get(edgeKey) ?? [];
      edgeList.push(section);
      edgeSections.set(edgeKey, edgeList);
    }

    /** @type {Set<string>} */
    const seen = new Set();
    for (const station of network.stations) {
      if (!adjacency.has(station.id) || seen.has(station.id)) continue;
      /** @type {string[]} */
      const component = [];
      const queue = [station.id];
      seen.add(station.id);
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const id = queue[cursor];
        component.push(id);
        for (const neighbor of adjacency.get(id) ?? []) {
          if (seen.has(neighbor)) continue;
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }

      const degrees = component.map((id) => adjacency.get(id)?.size ?? 0);
      if (degrees.some((degree) => degree > 2)) return null;
      const endpoints = component.filter((id) => (adjacency.get(id)?.size ?? 0) <= 1);
      if (endpoints.length === 0) return null;

      /** @type {string[]} */
      const order = [];
      /** @type {Set<string>} */
      const visited = new Set();
      /** @type {string | null} */
      let previous = null;
      /** @type {string | null} */
      let current = endpoints[0];
      while (current !== null && !visited.has(current)) {
        visited.add(current);
        order.push(current);
        /** @type {string | undefined} */
        const next = [...(adjacency.get(current) ?? [])].find((neighbor) => neighbor !== previous);
        previous = current;
        current = next ?? null;
      }
      if (order.length !== component.length) return null;

      const color = label ? (lineColors.get(label) ?? UNLABELED_COLOR) : UNLABELED_COLOR;
      candidateRoutes.push({ label, color, stations: order, edges: edgeSections });
      order.forEach((id) => included.add(id));
    }
  }

  const isolated = network.stations
    .filter((station) => !included.has(station.id))
    .map((station) => station.id);
  if (isolated.length > 0) {
    candidateRoutes.push({
      label: null,
      color: UNLABELED_COLOR,
      stations: isolated,
      edges: new Map(),
    });
    isolated.forEach((id) => included.add(id));
  }

  /** @type {Map<string, number>} */
  const routeCountByStation = new Map();
  for (const route of candidateRoutes) {
    for (const stationId of route.stations) {
      routeCountByStation.set(stationId, (routeCountByStation.get(stationId) ?? 0) + 1);
    }
  }

  /** @type {StripRoute[]} */
  const routes = [];
  /** @type {StripLink[]} */
  const links = [];
  for (const route of candidateRoutes) {
    const [fromId, toId] = route.stations;
    const isShortLink = route.label === null
      && route.stations.length === 2
      && (routeCountByStation.get(fromId) ?? 0) > 1
      && (routeCountByStation.get(toId) ?? 0) > 1;
    if (isShortLink && fromId && toId) {
      links.push({
        fromStationId: fromId,
        toStationId: toId,
        sections: route.edges.get(pairKey(fromId, toId)) ?? [],
      });
      continue;
    }
    routes.push(route);
  }

  routes.sort((left, right) => {
    if (left.label === right.label) return 0;
    if (left.label === null) return 1;
    if (right.label === null) return -1;
    return left.label.localeCompare(right.label, undefined, { numeric: true });
  });
  return { routes, links };
};

/**
 * @param {StripRoute} route
 * @returns {number}
 */
const routeLength = (route) => route.stations.length;

/**
 * @param {RouteEvaluation} left
 * @param {RouteEvaluation} right
 * @returns {boolean}
 */
const isBetterEvaluation = (left, right) => {
  if (left.maxSpan !== right.maxSpan) return left.maxSpan < right.maxSpan;
  if (left.sumSpan !== right.sumSpan) return left.sumSpan < right.sumSpan;
  return left.misalign < right.misalign;
};

/**
 * Choose chain orientations and horizontal offsets so shared stations line up
 * vertically, then center disconnected components in the same canvas width.
 * @param {StripRoute[]} routes
 * @param {Map<string, RouteOccurrence[]>} occurrences
 * @param {{ to: number, selfIndex: number, otherIndex: number }[][]} forest
 * @returns {StripLayout}
 */
const layoutStripRoutes = (routes, occurrences, forest) => {
  /**
   * @param {boolean[]} reversed
   * @returns {RouteEvaluation}
   */
  const evaluate = (reversed) => {
    /** @type {number[]} */
    const offsets = new Array(routes.length).fill(Number.NaN);
    /** @type {RouteComponent[]} */
    const components = [];
    for (let start = 0; start < routes.length; start += 1) {
      if (!Number.isNaN(offsets[start])) continue;
      offsets[start] = 0;
      /** @type {number[]} */
      const routeIndexes = [];
      /** @type {number[]} */
      const queue = [start];
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const routeIndex = queue[cursor];
        routeIndexes.push(routeIndex);
        for (const edge of forest[routeIndex]) {
          if (!Number.isNaN(offsets[edge.to])) continue;
          const stepA = stepFor(routes[routeIndex], edge.selfIndex, reversed[routeIndex]);
          const stepB = stepFor(routes[edge.to], edge.otherIndex, reversed[edge.to]);
          offsets[edge.to] = offsets[routeIndex] + stepA - stepB;
          queue.push(edge.to);
        }
      }
      let min = Infinity;
      let max = -Infinity;
      for (const routeIndex of routeIndexes) {
        const length = routeLength(routes[routeIndex]);
        min = Math.min(min, offsets[routeIndex]);
        max = Math.max(max, offsets[routeIndex] + length - 1);
      }
      components.push({ routeIndexes, min, max, span: max - min });
    }

    let misalign = 0;
    for (const occ of occurrences.values()) {
      if (occ.length < 2) continue;
      let min = Infinity;
      let max = -Infinity;
      for (const occurrence of occ) {
        const route = routes[occurrence.routeIndex];
        const x = offsets[occurrence.routeIndex]
          + stepFor(route, occurrence.index, reversed[occurrence.routeIndex]);
        min = Math.min(min, x);
        max = Math.max(max, x);
      }
      misalign += max - min;
    }

    let maxSpan = 0;
    let sumSpan = 0;
    for (const component of components) {
      maxSpan = Math.max(maxSpan, component.span);
      sumSpan += component.span;
    }
    return { offsets, components, maxSpan, sumSpan, misalign };
  };

  /** @type {boolean[]} */
  let bestReversed = new Array(routes.length).fill(false);
  const initialEvaluation = evaluate(bestReversed);
  let bestEvaluation = initialEvaluation;

  if (routes.length <= 10) {
    const totalMasks = 1 << routes.length;
    for (let mask = 1; mask < totalMasks; mask += 1) {
      /** @type {boolean[]} */
      const reversed = Array.from(
        { length: routes.length },
        (_, index) => (mask & (1 << index)) !== 0,
      );
      const evaluation = evaluate(reversed);
      if (isBetterEvaluation(evaluation, bestEvaluation)) {
        bestEvaluation = evaluation;
        bestReversed = reversed;
      }
    }
  } else {
    for (let pass = 0; pass < 3; pass += 1) {
      let improved = false;
      for (let index = 0; index < routes.length; index += 1) {
        const trial = [...bestReversed];
        trial[index] = !trial[index];
        const evaluation = evaluate(trial);
        if (isBetterEvaluation(evaluation, bestEvaluation)) {
          bestEvaluation = evaluation;
          bestReversed = trial;
          improved = true;
        }
      }
      if (!improved) break;
    }
  }

  const contentSpanUnits = bestEvaluation.maxSpan;
  /** @type {number[]} */
  const offsets = [...bestEvaluation.offsets];
  for (const component of bestEvaluation.components) {
    const shift = -component.min + ((contentSpanUnits - component.span) / 2);
    for (const routeIndex of component.routeIndexes) {
      offsets[routeIndex] += shift;
    }
  }

  return {
    reversed: bestReversed,
    offsets,
    contentSpanUnits,
    occurrences,
    components: bestEvaluation.components,
  };
};

/**
 * @param {number[]} items
 * @param {(order: number[]) => void} visit
 */
const forEachPermutation = (items, visit) => {
  const order = [...items];
  /** @param {number} index */
  const permute = (index) => {
    if (index === order.length) {
      visit([...order]);
      return;
    }
    for (let swap = index; swap < order.length; swap += 1) {
      const left = order[index];
      const right = order[swap];
      order[index] = right;
      order[swap] = left;
      permute(index + 1);
      order[index] = left;
      order[swap] = right;
    }
  };
  permute(0);
};

/**
 * Pick a row order that keeps shared stations close and avoids drawing
 * transfer connectors across other routes.
 * @param {StripRoute[]} routes
 * @param {StripLayout} layout
 * @returns {number[]}
 */
const orderStripRoutes = (routes, layout) => {
  const { offsets, reversed, occurrences, components } = layout;
  const shared = [...occurrences.values()]
    .filter((occ) => new Set(occ.map((occurrence) => occurrence.routeIndex)).size > 1);

  /** @param {number[]} order @returns {number} */
  const scoreOrder = (order) => {
    /** @type {Map<number, number>} */
    const rowByRoute = new Map();
    order.forEach((routeIndex, row) => rowByRoute.set(routeIndex, row));
    let score = 0;
    for (const occ of shared) {
      const occurrencesInOrder = occ.filter((occurrence) => rowByRoute.has(occurrence.routeIndex));
      if (occurrencesInOrder.length < 2) continue;
      const rows = occurrencesInOrder.map((occurrence) => (
        rowByRoute.get(occurrence.routeIndex) ?? 0
      ));
      const xs = occurrencesInOrder.map((occurrence) => (
        offsets[occurrence.routeIndex]
        + stepFor(
          routes[occurrence.routeIndex],
          occurrence.index,
          reversed[occurrence.routeIndex],
        )
      ));
      const minRow = Math.min(...rows);
      const maxRow = Math.max(...rows);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const rowSpan = maxRow - minRow;
      score += rowSpan * 4 + Math.abs(maxX - minX) * 2;
      if (rowSpan <= 1) continue;
      for (let row = minRow + 1; row < maxRow; row += 1) {
        const routeIndex = order[row];
        const routeMin = offsets[routeIndex];
        const routeMax = routeMin + routeLength(routes[routeIndex]) - 1;
        if (maxX >= routeMin - 0.01 && minX <= routeMax + 0.01) score += 25;
      }
    }
    return score;
  };

  /** @param {number[]} group @returns {number[]} */
  const optimizeGroup = (group) => {
    if (group.length <= 1) return [...group];
    if (group.length <= 7) {
      /** @type {number[]} */
      let best = [...group];
      let bestScore = Infinity;
      forEachPermutation(group, (order) => {
        const score = scoreOrder(order);
        if (score < bestScore) {
          bestScore = score;
          best = order;
        }
      });
      return best;
    }
    const order = [...group];
    let currentScore = scoreOrder(order);
    let improved = true;
    while (improved) {
      improved = false;
      for (let left = 0; left < order.length - 1; left += 1) {
        for (let right = left + 1; right < order.length; right += 1) {
          [order[left], order[right]] = [order[right], order[left]];
          const score = scoreOrder(order);
          if (score < currentScore) {
            currentScore = score;
            improved = true;
          } else {
            [order[left], order[right]] = [order[right], order[left]];
          }
        }
      }
    }
    return order;
  };

  const componentGroups = components
    .map((component) => component.routeIndexes)
    .sort((left, right) => Math.min(...left) - Math.min(...right));
  /** @type {number[]} */
  const finalOrder = [];
  for (const group of componentGroups) {
    finalOrder.push(...optimizeGroup(group));
  }
  return finalOrder;
};

/**
 * Render the network as a compact stack of horizontal line strips. Stations
 * shared by multiple lines line up vertically and are joined by transfer bars.
 * @param {Network} network
 * @param {Map<string, string>} lineColors
 * @returns {GraphResult | null}
 */
const buildStripMap = (network, lineColors) => {
  const built = buildStripRoutes(network, lineColors);
  if (!built || built.routes.length === 0) return null;
  const { routes, links } = built;

  /** @type {Map<string, RouteOccurrence[]>} */
  const occurrences = new Map();
  routes.forEach((route, routeIndex) => {
    route.stations.forEach((stationId, index) => {
      const list = occurrences.get(stationId) ?? [];
      list.push({ routeIndex, index });
      occurrences.set(stationId, list);
    });
  });

  /** @type {{ to: number, selfIndex: number, otherIndex: number }[][]} */
  const forest = routes.map(() => []);
  const parents = routes.map((_, index) => index);
  /** @param {number} index @returns {number} */
  const find = (index) => {
    let current = index;
    while (parents[current] !== current) {
      parents[current] = parents[parents[current]];
      current = parents[current];
    }
    return current;
  };
  for (const occ of occurrences.values()) {
    for (let index = 1; index < occ.length; index += 1) {
      const left = occ[0];
      const right = occ[index];
      if (left.routeIndex === right.routeIndex) continue;
      const leftRoot = find(left.routeIndex);
      const rightRoot = find(right.routeIndex);
      if (leftRoot === rightRoot) continue;
      parents[leftRoot] = rightRoot;
      forest[left.routeIndex].push({
        to: right.routeIndex,
        selfIndex: left.index,
        otherIndex: right.index,
      });
      forest[right.routeIndex].push({
        to: left.routeIndex,
        selfIndex: right.index,
        otherIndex: left.index,
      });
    }
  }

  const layout = layoutStripRoutes(routes, occurrences, forest);
  const rowOrder = orderStripRoutes(routes, layout);
  /** @type {Map<number, number>} */
  const rowByRoute = new Map();
  rowOrder.forEach((routeIndex, row) => rowByRoute.set(routeIndex, row));

  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  const {
    minWidth,
    maxPlotWidth,
    minStationSpacing,
    maxStationSpacing,
    labelFontSize,
    labelAngleDegrees,
    labelOffset,
    rowClearance,
    margin,
    stationRadius,
    interchangeRadius,
  } = MAP_DIMENSIONS;

  const maxNameLength = Math.max(
    1,
    ...network.stations.map((station) => station.name.length),
  );
  const maxBadgeLength = Math.max(0, ...routes.map((route) => route.label?.length ?? 0));
  const angleRadians = (labelAngleDegrees * Math.PI) / 180;
  const maxLabelWidth = maxNameLength * labelFontSize * 0.56;
  const labelDrop = labelOffset + (maxLabelWidth * Math.sin(angleRadians)) + 6;
  const rowGap = Math.ceil(labelDrop + rowClearance);
  const leftMargin = Math.ceil((maxLabelWidth * Math.cos(angleRadians)) + 16);
  const rightMargin = maxBadgeLength > 0
    ? Math.ceil((maxBadgeLength * 6.2) + 32)
    : 26;
  const spacing = Math.min(
    maxStationSpacing,
    Math.max(minStationSpacing, maxPlotWidth / Math.max(1, layout.contentSpanUnits)),
  );
  const plotWidth = layout.contentSpanUnits * spacing;
  const contentWidth = Math.max(minWidth - leftMargin - rightMargin, plotWidth);
  const width = Math.ceil(leftMargin + contentWidth + rightMargin);
  const plotLeft = leftMargin + ((contentWidth - plotWidth) / 2);
  const rowCount = rowOrder.length;
  const height = Math.ceil(
    margin.top
    + (Math.max(0, rowCount - 1) * rowGap)
    + labelDrop
    + margin.bottom,
  );

  /** @param {number} units @returns {number} */
  const scaleX = (units) => plotLeft + (units * spacing);
  /** @param {number} routeIndex @returns {number} */
  const routeY = (routeIndex) => (
    margin.top + ((rowByRoute.get(routeIndex) ?? 0) * rowGap)
  );
  /** @param {RouteOccurrence} occurrence @returns {number} */
  const occurrenceX = (occurrence) => scaleX(
    layout.offsets[occurrence.routeIndex]
    + stepFor(
      routes[occurrence.routeIndex],
      occurrence.index,
      layout.reversed[occurrence.routeIndex],
    ),
  );

  /** @type {string[]} */
  const connectorMarkup = [];
  for (const [stationId, occ] of occurrences) {
    const uniqueRoutes = new Set(occ.map((occurrence) => occurrence.routeIndex));
    if (uniqueRoutes.size < 2) continue;
    const station = stationById.get(stationId);
    const points = occ.map((occurrence) => ({
      x: occurrenceX(occurrence),
      y: routeY(occurrence.routeIndex),
    }));
    const title = `Transfer · ${station?.name ?? stationId}`;
    const xSpread = Math.max(...points.map((point) => point.x))
      - Math.min(...points.map((point) => point.x));
    let pathMarkup = '';
    if (xSpread < 0.5) {
      const x = points[0].x;
      const minY = Math.min(...points.map((point) => point.y));
      const maxY = Math.max(...points.map((point) => point.y));
      pathMarkup = `<line x1="${x}" y1="${minY}" x2="${x}" y2="${maxY}" stroke="#9aa8b9" stroke-width="2.2" stroke-linecap="round"/>`;
    } else {
      const sorted = [...points].sort((left, right) => left.y - right.y);
      for (let index = 0; index < sorted.length - 1; index += 1) {
        const start = sorted[index];
        const end = sorted[index + 1];
        const midY = (start.y + end.y) / 2;
        pathMarkup += `<path d="M ${start.x} ${start.y} L ${start.x} ${midY} L ${end.x} ${midY} L ${end.x} ${end.y}" fill="none" stroke="#9aa8b9" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
    connectorMarkup.push(`<g><title>${escapeHtml(title)}</title>${pathMarkup}</g>`);
  }

  /** @type {string[]} */
  const linkMarkup = [];
  for (const link of links) {
    const fromOccurrence = occurrences.get(link.fromStationId)?.[0];
    const toOccurrence = occurrences.get(link.toStationId)?.[0];
    if (!fromOccurrence || !toOccurrence) continue;
    const fromStation = stationById.get(link.fromStationId);
    const toStation = stationById.get(link.toStationId);
    const x1 = occurrenceX(fromOccurrence);
    const y1 = routeY(fromOccurrence.routeIndex);
    const x2 = occurrenceX(toOccurrence);
    const y2 = routeY(toOccurrence.routeIndex);
    const section = link.sections[0];
    const title = section && fromStation && toStation
      ? `${fromStation.name} ↔ ${toStation.name} · ${formatNumber(section.distanceKm)} km · ${formatNumber(section.speedKmh)} km/h`
      : `${fromStation?.name ?? link.fromStationId} ↔ ${toStation?.name ?? link.toStationId}`;
    const midY = (y1 + y2) / 2;
    const path = Math.abs(y1 - y2) < 0.5
      ? `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${UNLABELED_COLOR}" stroke-width="3" stroke-linecap="round"/>`
      : `<path d="M ${x1} ${y1} C ${x1} ${midY} ${x2} ${midY} ${x2} ${y2}" fill="none" stroke="${UNLABELED_COLOR}" stroke-width="3" stroke-linecap="round"/>`;
    linkMarkup.push(`<g><title>${escapeHtml(title)}</title>${path}</g>`);
  }

  /** @type {string[]} */
  const segmentMarkup = [];
  routes.forEach((route, routeIndex) => {
    const y = routeY(routeIndex);
    for (let index = 0; index < route.stations.length - 1; index += 1) {
      const fromId = route.stations[index];
      const toId = route.stations[index + 1];
      const sections = route.edges.get(pairKey(fromId, toId)) ?? [];
      if (sections.length === 0) continue;
      const section = sections[0];
      const fromStation = stationById.get(fromId);
      const toStation = stationById.get(toId);
      const x1 = scaleX(
        layout.offsets[routeIndex]
        + stepFor(route, index, layout.reversed[routeIndex]),
      );
      const x2 = scaleX(
        layout.offsets[routeIndex]
        + stepFor(route, index + 1, layout.reversed[routeIndex]),
      );
      const title = fromStation && toStation
        ? `${fromStation.name} ↔ ${toStation.name} · ${formatNumber(section.distanceKm)} km · ${formatNumber(section.speedKmh)} km/h`
        : `${fromStation?.name ?? fromId} ↔ ${toStation?.name ?? toId}`;
      segmentMarkup.push(
        `<g><title>${escapeHtml(title)}</title><line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${route.color}" stroke-width="4" stroke-linecap="round"/></g>`,
      );
    }
  });

  /** @type {Set<string>} */
  const interchangeStations = new Set();
  for (const [stationId, occ] of occurrences) {
    const station = stationById.get(stationId);
    const routeCount = new Set(occ.map((occurrence) => occurrence.routeIndex)).size;
    const declaredLines = new Set(station?.lines ?? []).size;
    if (routeCount > 1 || declaredLines > 1) interchangeStations.add(stationId);
  }
  for (const link of links) {
    interchangeStations.add(link.fromStationId);
    interchangeStations.add(link.toStationId);
  }

  /** @type {string[]} */
  const nodeMarkup = [];
  const labelYOffset = labelOffset;
  /** @type {Map<string, number>} */
  const labelOwner = new Map();
  for (const [stationId, occ] of occurrences) {
    const candidates = [...occ].sort((left, right) => {
      const leftLabeled = routes[left.routeIndex].label ? 0 : 1;
      const rightLabeled = routes[right.routeIndex].label ? 0 : 1;
      if (leftLabeled !== rightLabeled) return leftLabeled - rightLabeled;
      const leftRow = rowByRoute.get(left.routeIndex) ?? 0;
      const rightRow = rowByRoute.get(right.routeIndex) ?? 0;
      if (leftRow !== rightRow) return leftRow - rightRow;
      return left.routeIndex - right.routeIndex;
    });
    if (candidates.length > 0) labelOwner.set(stationId, candidates[0].routeIndex);
  }
  routes.forEach((route, routeIndex) => {
    const y = routeY(routeIndex);
    route.stations.forEach((stationId, index) => {
      const station = stationById.get(stationId);
      if (!station) return;
      const x = scaleX(
        layout.offsets[routeIndex]
        + stepFor(route, index, layout.reversed[routeIndex]),
      );
      const isInterchange = interchangeStations.has(stationId);
      const radius = isInterchange ? interchangeRadius : stationRadius;
      const stroke = isInterchange ? '#172235' : route.color;
      const stationLineLabel = Array.isArray(station.lines) && station.lines.length > 0
        ? ` · ${station.lines.join(', ')}`
        : '';
      const title = `${station.name} · ${station.tracks} tracks${stationLineLabel}`;
      const labelY = y + labelYOffset;
      const showLabel = labelOwner.get(stationId) === routeIndex;
      nodeMarkup.push([
        `<g><title>${escapeHtml(title)}</title>`,
        `<circle cx="${x}" cy="${y}" r="${radius}" fill="#fff" stroke="${stroke}" stroke-width="2.2"/>`,
        showLabel
          ? `<text x="${x}" y="${labelY}" text-anchor="end" transform="rotate(-${labelAngleDegrees} ${x} ${labelY})" fill="#435166" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" paint-order="stroke" font-family="Manrope" font-size="${labelFontSize}" font-weight="600">${escapeHtml(station.name)}</text>`
          : '',
        '</g>',
      ].join(''));
    });
  });

  /** @type {string[]} */
  const badgeMarkup = [];
  routes.forEach((route, routeIndex) => {
    if (!route.label) return;
    const y = routeY(routeIndex);
    const badgeWidth = Math.ceil((route.label.length * 6.2) + 10);
    const right = width - 14;
    const left = right - badgeWidth;
    badgeMarkup.push([
      `<g><title>Line ${escapeHtml(route.label)}</title>`,
      `<rect x="${left}" y="${y - 9}" width="${badgeWidth}" height="18" rx="4" fill="${route.color}"/>`,
      `<text x="${left + (badgeWidth / 2)}" y="${y + 3.5}" text-anchor="middle" fill="#fff" font-family="DM Mono" font-size="10" font-weight="500">${escapeHtml(route.label)}</text>`,
      '</g>',
    ].join(''));
  });

  return {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    markup: [
      `<rect x="0" y="0" width="${width}" height="${height}" fill="#fff"/>`,
      ...connectorMarkup,
      ...linkMarkup,
      ...segmentMarkup,
      ...nodeMarkup,
      ...badgeMarkup,
    ].join(''),
  };
};

/**
 * @param {Network} network
 * @returns {Map<string, AdjacencyEntry[]>}
 */
const buildAdjacency = (network) => {
  /** @type {Map<string, AdjacencyEntry[]>} */
  const adjacency = new Map();
  network.stations.forEach((station) => adjacency.set(station.id, []));
  for (const section of network.sections) {
    const from = adjacency.get(section.fromStationId);
    const to = adjacency.get(section.toStationId);
    if (!from || !to) continue;
    from.push({ stationId: section.toStationId, section });
    to.push({ stationId: section.fromStationId, section });
  }
  return adjacency;
};

/**
 * @param {string[]} component
 * @param {Map<string, AdjacencyEntry[]>} adjacency
 * @returns {string[] | null}
 */
const getChainOrder = (component, adjacency) => {
  const degrees = component.map((id) => adjacency.get(id)?.length ?? 0);
  if (degrees.some((degree) => degree > 2)) return null;
  const endpoints = component.filter((id) => (adjacency.get(id)?.length ?? 0) <= 1);
  if (endpoints.length === 0) return null;

  /** @type {string[]} */
  const order = [];
  const visited = new Set();
  /** @type {string | null} */
  let previous = null;
  /** @type {string | null} */
  let current = endpoints[0];
  while (current !== null && !visited.has(current)) {
    visited.add(current);
    order.push(current);
    /** @type {AdjacencyEntry | undefined} */
    const next = (adjacency.get(current) ?? []).find((entry) => entry.stationId !== previous);
    previous = current;
    current = next?.stationId ?? null;
  }
  return order.length === component.length ? order : null;
};

/**
 * @param {string[]} component
 * @param {Map<string, AdjacencyEntry[]>} adjacency
 * @returns {{ order: string[], layers: Map<string, number> } | null}
 */
const getLayeredOrder = (component, adjacency) => {
  if (component.length === 0) return null;
  /** @type {Map<string, number>} */
  const layers = new Map([[component[0], 0]]);
  const queue = [component[0]];
  while (queue.length > 0) {
    const id = /** @type {string} */ (queue.shift());
    const layer = layers.get(id) ?? 0;
    for (const entry of adjacency.get(id) ?? []) {
      if (layers.has(entry.stationId)) continue;
      layers.set(entry.stationId, layer + 1);
      queue.push(entry.stationId);
    }
  }
  for (const id of component) {
    if (!layers.has(id)) layers.set(id, 0);
  }
  const order = [...component].sort((left, right) => (
    (layers.get(left) ?? 0) - (layers.get(right) ?? 0)
  ));
  return { order, layers };
};

/**
 * Fallback layout for networks where a line label branches or forms a cycle.
 * @param {Network} network
 * @returns {GraphResult}
 */
const buildFallbackMap = (network) => {
  const {
    margin,
    minWidth,
    stationSpacing,
    chainRowHeight,
    columnSpacing,
    branchRowSpacing,
    minRowHeight,
    nodeRadius,
  } = FALLBACK_DIMENSIONS;
  if (network.stations.length === 0) {
    return {
      width: minWidth,
      height: 220,
      viewBox: `0 0 ${minWidth} 220`,
      markup: `<rect x="0" y="0" width="${minWidth}" height="220" fill="#fff"/>`,
    };
  }

  const lineColors = createLineColors(network);
  const stationById = new Map(network.stations.map((station) => [station.id, station]));
  const adjacency = buildAdjacency(network);

  /** @type {string[][]} */
  const components = [];
  const seen = new Set();
  for (const station of network.stations) {
    if (seen.has(station.id)) continue;
    /** @type {string[]} */
    const component = [];
    const queue = [station.id];
    seen.add(station.id);
    while (queue.length > 0) {
      const id = /** @type {string} */ (queue.shift());
      component.push(id);
      for (const entry of adjacency.get(id) ?? []) {
        if (seen.has(entry.stationId)) continue;
        seen.add(entry.stationId);
        queue.push(entry.stationId);
      }
    }
    components.push(component);
  }

  /** @type {Map<string, string>} */
  const stationColors = new Map();
  components.forEach((component, componentIndex) => {
    const fallbackColor = TRAIN_COLORS[(lineColors.size + componentIndex) % TRAIN_COLORS.length];
    for (const id of component) {
      const station = stationById.get(id);
      const label = station ? primaryLine(station) : null;
      stationColors.set(id, (label ? lineColors.get(label) : null) ?? fallbackColor);
    }
  });

  /**
   * @typedef {object} ComponentLayout
   * @property {MapNode[]} nodes
   * @property {number} width
   * @property {number} height
   */

  /** @type {ComponentLayout[]} */
  const layouts = components.map((component, componentIndex) => {
    const chain = getChainOrder(component, adjacency);
    if (chain) {
      const width = Math.max(0, (chain.length - 1) * stationSpacing);
      const nodes = chain.map((id, index) => {
        /** @type {'below' | 'above'} */
        const labelPlacement = index % 2 === 0 ? 'below' : 'above';
        return {
          station: /** @type {Station} */ (stationById.get(id)),
          x: index * stationSpacing,
          y: 0,
          componentIndex,
          labelPlacement,
        };
      });
      return { nodes, width, height: chainRowHeight };
    }

    const layered = getLayeredOrder(component, adjacency);
    const order = layered?.order ?? component;
    const layers = layered?.layers ?? new Map(component.map((id) => [id, 0]));
    /** @type {Map<number, string[]>} */
    const columns = new Map();
    for (const id of order) {
      const layer = layers.get(id) ?? 0;
      const column = columns.get(layer) ?? [];
      column.push(id);
      columns.set(layer, column);
    }
    const layerKeys = [...columns.keys()].sort((left, right) => left - right);
    const maxColumn = layerKeys.length > 0 ? Math.max(...layerKeys) : 0;
    const maxCount = Math.max(1, ...[...columns.values()].map((column) => column.length));
    const height = Math.max(minRowHeight, (maxCount * branchRowSpacing) + 88);
    /** @type {MapNode[]} */
    const nodes = [];
    for (const layer of layerKeys) {
      const column = columns.get(layer) ?? [];
      column.forEach((id, index) => {
        nodes.push({
          station: /** @type {Station} */ (stationById.get(id)),
          x: layer * columnSpacing,
          y: (index - (column.length - 1) / 2) * branchRowSpacing,
          componentIndex,
          labelPlacement: 'right',
        });
      });
    }
    return { nodes, width: maxColumn * columnSpacing, height };
  });

  const contentWidth = Math.max(
    minWidth - margin.left - margin.right,
    ...layouts.map((layout) => layout.width),
  );
  const width = margin.left + contentWidth + margin.right;
  let cursorY = margin.top;

  /** @type {Map<string, { node: MapNode, x: number, y: number }>} */
  const placedNodes = new Map();
  for (const layout of layouts) {
    const offsetX = margin.left + ((contentWidth - layout.width) / 2);
    const centerY = cursorY + (layout.height / 2);
    for (const node of layout.nodes) {
      placedNodes.set(node.station.id, {
        node,
        x: offsetX + node.x,
        y: centerY + node.y,
      });
    }
    cursorY += layout.height;
  }
  const height = cursorY + margin.bottom;

  const edgesMarkup = network.sections.flatMap((section) => {
    const from = placedNodes.get(section.fromStationId);
    const to = placedNodes.get(section.toStationId);
    if (!from || !to) return [];
    const line = primaryLine(section);
    const color = (line ? lineColors.get(line) : null)
      ?? stationColors.get(section.fromStationId)
      ?? stationColors.get(section.toStationId)
      ?? TRAIN_COLORS[0];
    const title = `${from.node.station.name} ↔ ${to.node.station.name} · ${formatNumber(section.distanceKm)} km · ${formatNumber(section.speedKmh)} km/h`;
    const trackCount = Math.max(1, Math.round(Number.isFinite(section.tracks) ? section.tracks : 1));
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy) || 1;
    const normalX = -dy / length;
    const normalY = dx / length;
    const trackSpacing = 4;
    const trackLines = Array.from({ length: trackCount }, (_, trackIndex) => {
      const offset = (trackIndex - (trackCount - 1) / 2) * trackSpacing;
      const offsetX = normalX * offset;
      const offsetY = normalY * offset;
      return `<line x1="${from.x + offsetX}" y1="${from.y + offsetY}" x2="${to.x + offsetX}" y2="${to.y + offsetY}" stroke="${color}" stroke-width="${trackCount > 1 ? 2.2 : 3}" stroke-linecap="round"/>`;
    }).join('');
    return [`<g><title>${escapeHtml(title)}</title>${trackLines}</g>`];
  });

  const nodesMarkup = [...placedNodes.values()].map(({ node, x, y }) => {
    const { station, labelPlacement } = node;
    const color = stationColors.get(station.id) ?? TRAIN_COLORS[0];
    const label = labelPlacement === 'right'
      ? { x: x + 11, y: y + 4, anchor: 'start' }
      : labelPlacement === 'above'
        ? { x, y: y - 14, anchor: 'middle' }
        : { x, y: y + 24, anchor: 'middle' };
    const lineLabel = Array.isArray(station.lines) && station.lines.length > 0
      ? ` · ${station.lines.join(', ')}`
      : '';
    const title = `${station.name} · ${station.tracks} tracks${lineLabel}`;
    return [
      `<g><title>${escapeHtml(title)}</title>`,
      `<circle cx="${x}" cy="${y}" r="${nodeRadius}" fill="#fff" stroke="${color}" stroke-width="2.5"/>`,
      `<text x="${label.x}" y="${label.y}" text-anchor="${label.anchor}" fill="#4a586d" font-family="Manrope" font-size="11" font-weight="600">${escapeHtml(station.name)}</text>`,
      '</g>',
    ].join('');
  });

  return {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    markup: [
      `<rect x="0" y="0" width="${width}" height="${height}" fill="#fff"/>`,
      ...edgesMarkup,
      ...nodesMarkup,
    ].join(''),
  };
};

/**
 * Build a compact, read-only schematic map of the network. Line routes are
 * arranged as readable horizontal strips with aligned interchanges; irregular
 * networks fall back to a layered graph layout.
 * @param {Network} network
 * @returns {GraphResult}
 */
export const buildNetworkMap = (network) => {
  if (network.stations.length === 0) {
    const { minWidth } = MAP_DIMENSIONS;
    return {
      width: minWidth,
      height: 220,
      viewBox: `0 0 ${minWidth} 220`,
      markup: `<rect x="0" y="0" width="${minWidth}" height="220" fill="#fff"/>`,
    };
  }
  const lineColors = createLineColors(network);
  const stripMap = buildStripMap(network, lineColors);
  if (stripMap) return stripMap;
  return buildFallbackMap(network);
};
