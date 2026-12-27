import { escapeHtml, formatTime } from './utils.js';
import { getRouteGeometry, projectServiceOnRoute } from './domain.js';

/** @typedef {import('./types.js').ExpandedTrainService} ExpandedTrainService */
/** @typedef {import('./types.js').GraphResult} GraphResult */
/** @typedef {import('./types.js').Network} Network */
/** @typedef {import('./types.js').PathLeg} PathLeg */
/** @typedef {import('./types.js').RouteServiceSegment} RouteServiceSegment */

export const TRAIN_COLORS = Object.freeze([
  '#ef865b',
  '#4d82c4',
  '#9b68b0',
  '#d49a32',
  '#2f9b78',
  '#d45c79',
]);

const DIMENSIONS = Object.freeze({
  margin: Object.freeze({ top: 25, right: 30, bottom: 43, left: 116 }),
  labelStepMinutes: 30,
  gridStepMinutes: 5,
});

/**
 * @param {Network} network
 * @param {PathLeg[]} referenceRoute
 * @param {ExpandedTrainService[]} trains
 * @param {{ height?: number }} [options]
 * @returns {GraphResult}
 */
export const buildTrainGraph = (network, referenceRoute, trains, options = {}) => {
  const { margin, labelStepMinutes, gridStepMinutes } = DIMENSIONS;
  const geometry = getRouteGeometry(network, referenceRoute);
  if (!geometry) throw new RangeError('Invalid geometry for reference route');
  const stations = geometry.stations;
  const sections = geometry.sections;
  const stationDistances = geometry.stationDistances;
  const totalDistance = geometry.totalDistance;
  const groupIds = [...new Set(trains.map((train) => train.groupId ?? train.id))];

  const series = trains.map((train) => ({
    train,
    color: TRAIN_COLORS[groupIds.indexOf(train.groupId ?? train.id) % TRAIN_COLORS.length],
    segments: projectServiceOnRoute(network, referenceRoute, train),
  })).filter(({ segments }) => segments.some((segment) => segment.points.length > 0));

  if (series.length === 0) {
    return {
      width: 1400,
      height: 420,
      viewBox: '0 0 1400 420',
      markup: '<rect x="0" y="0" width="1400" height="420" fill="#fff"/>',
    };
  }

  let earliest = Infinity;
  let latest = -Infinity;
  for (const { segments } of series) {
    for (const segment of segments) {
      for (const point of segment.points) {
        earliest = Math.min(earliest, point.arrivalMinute);
        latest = Math.max(latest, point.departureMinute);
      }
    }
  }
  const startMinutes = Math.floor(earliest / 30) * 30;
  const finishMinutes = Math.max(startMinutes + 30, Math.ceil(latest / 30) * 30);
  const totalMinutes = finishMinutes - startMinutes;

  const width = Math.min(2200, Math.max(1400, margin.left + margin.right + Math.round(totalMinutes * 5)));
  const stationRowHeight = 28;
  const defaultHeight = Math.min(1200, Math.max(420, margin.top + margin.bottom + ((stations.length - 1) * stationRowHeight)));
  const requestedHeight = options.height;
  const height = typeof requestedHeight === 'number' && Number.isFinite(requestedHeight)
    ? Math.max(240, Math.round(requestedHeight))
    : defaultHeight;
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;

  /** @param {number} minute @returns {number} */
  const scaleX = (minute) => margin.left + ((minute - startMinutes) / totalMinutes) * plotWidth;
  /** @param {number} distance @returns {number} */
  const scaleY = (distance) => (
    margin.top + (totalDistance === 0 ? 0 : (distance / totalDistance) * plotHeight)
  );

  const gridCount = Math.floor(totalMinutes / gridStepMinutes) + 1;
  const gridMarkup = Array.from({ length: gridCount }, (_, step) => {
    const minute = startMinutes + (step * gridStepMinutes);
    const xPos = scaleX(minute);
    const isLabelMark = minute % labelStepMinutes === 0;
    const isHourMark = minute % 60 === 0;
    const gridStroke = isHourMark ? '#c9d2dd' : isLabelMark ? '#d5dde7' : '#e4e9ef';
    const gridStrokeWidth = isHourMark || isLabelMark ? '1.5' : '1';
    return [
      `<line x1="${xPos}" y1="${margin.top}" x2="${xPos}" y2="${margin.top + plotHeight}" stroke="${gridStroke}" stroke-width="${gridStrokeWidth}"/>`,
      isLabelMark
        ? [
          `<text x="${xPos}" y="${margin.top - 8}" text-anchor="middle" fill="#7c889a" font-family="DM Mono" font-size="11">${formatTime(minute)}</text>`,
          `<text x="${xPos}" y="${height - 16}" text-anchor="middle" fill="#7c889a" font-family="DM Mono" font-size="11">${formatTime(minute)}</text>`,
        ].join('')
        : '',
    ].join('');
  });

  const stationMarkup = stations.map((station, index) => {
    const yPos = scaleY(stationDistances[index]);
    const platformLine = station.tracks > 1
      ? `<line x1="${margin.left}" y1="${yPos}" x2="${width - margin.right}" y2="${yPos}" stroke="#e4e9ef" stroke-width="1"/>`
      : '';
    return [
      platformLine,
      `<text x="${margin.left - 24}" y="${yPos + 4}" text-anchor="end" fill="#4a586d" font-family="Manrope" font-size="12" font-weight="600">${escapeHtml(station.name)}</text>`,
    ].join('');
  });

  /**
   * @param {RouteServiceSegment} segment
   * @param {string} color
   * @returns {string}
   */
  const renderSegment = (segment, color) => {
    const polylineCoords = segment.points
      .flatMap(({ routeDistanceKm, arrivalMinute, departureMinute }) => {
        const yPos = scaleY(routeDistanceKm);
        return [`${scaleX(arrivalMinute)},${yPos}`, `${scaleX(departureMinute)},${yPos}`];
      })
      .join(' ');

    const markers = segment.points.map(({ routeDistanceKm, arrivalMinute, departureMinute }) => {
      const xStart = scaleX(arrivalMinute);
      const xEnd = scaleX(departureMinute);
      const yPos = scaleY(routeDistanceKm);
      return xEnd - xStart > 1
        ? `<line x1="${xStart}" y1="${yPos}" x2="${xEnd}" y2="${yPos}" stroke="${color}" stroke-opacity=".35" stroke-width="1" stroke-linecap="round"/>`
        : '';
    }).join('');

    const first = segment.points[0];
    const last = segment.points[segment.points.length - 1];
    const continuationMarkers = [
      segment.continuesBefore
        ? `<circle cx="${scaleX(first.arrivalMinute)}" cy="${scaleY(first.routeDistanceKm)}" r="2.6" fill="#fff" stroke="${color}" stroke-width="1"/>`
        : '',
      segment.continuesAfter
        ? `<circle cx="${scaleX(last.departureMinute)}" cy="${scaleY(last.routeDistanceKm)}" r="2.6" fill="#fff" stroke="${color}" stroke-width="1"/>`
        : '',
    ].join('');

    return [
      `<polyline points="${polylineCoords}" fill="none" stroke="${color}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/>`,
      markers,
      continuationMarkers,
    ].join('');
  };

  const trainMarkup = series.map(({ color, segments }) => segments
    .map((segment) => renderSegment(segment, color))
    .join(''));
  const trackAxisX = margin.left - 12;
  const trackSpacing = 3;

  const sectionTracksMarkup = sections.map((section, index) => {
    const y1 = scaleY(stationDistances[index]);
    const y2 = scaleY(stationDistances[index + 1]);
    const trackCount = section.tracks;
    const separatorCount = trackCount - 1;
    const startOffset = -((separatorCount - 1) * trackSpacing) / 2;

    return Array.from({ length: separatorCount }, (_, separatorIndex) => {
      const xPos = trackAxisX + startOffset + (separatorIndex * trackSpacing);
      return `<line x1="${xPos}" y1="${y1}" x2="${xPos}" y2="${y2}" stroke="#0d9f91" stroke-width="1.5"/>`;
    }).join('');
  });
  const baseline = `<line x1="${margin.left}" y1="${margin.top}" x2="${width - margin.right}" y2="${margin.top}" stroke="#c2ccd8" stroke-width="1"/>`;

  return {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    markup: [
      `<rect x="0" y="0" width="${width}" height="${height}" fill="#fff"/>`,
      ...gridMarkup,
      ...sectionTracksMarkup,
      ...stationMarkup,
      ...trainMarkup,
      baseline,
    ].join(''),
  };
};
