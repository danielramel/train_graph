import { escapeHtml, formatTime, parseTime } from './utils.js';
import { projectTimetableRows } from './domain.js';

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

const toTimelinePoints = (rows, serviceStartMinute) => (
  rows.reduce((acc, item, index) => {
    const arrivalMinute = index === 0
      ? serviceStartMinute ?? parseTime(item.row.arrival)
      : acc[index - 1].departureMinute + item.row.run;
    const departureMinute = arrivalMinute + item.row.dwell;
    return [...acc, { ...item, arrivalMinute, departureMinute }];
  }, [])
);

export const buildTrainGraph = (stations, trains) => {
  const { margin, labelStepMinutes, gridStepMinutes } = DIMENSIONS;
  const totalDistance = stations[stations.length - 1].distance;
  const groupIds = [...new Set(trains.map((train) => train.groupId ?? train.id))];

  const series = trains.map((train) => ({
    train,
    color: TRAIN_COLORS[groupIds.indexOf(train.groupId ?? train.id) % TRAIN_COLORS.length],
    points: toTimelinePoints(
      projectTimetableRows(stations, train),
      train.serviceStartMinute,
    ),
  }));

  const earliest = Math.min(...series.map(({ points }) => points[0].arrivalMinute));
  const latest = Math.max(...series.map(({ points }) => points[points.length - 1].departureMinute));
  const startMinutes = Math.floor(earliest / 30) * 30;
  const finishMinutes = Math.max(startMinutes + 30, Math.ceil(latest / 30) * 30);
  const totalMinutes = finishMinutes - startMinutes;

  const width = Math.min(2200, Math.max(1400, margin.left + margin.right + Math.round(totalMinutes * 5)));
  const stationRowHeight = 28;
  const height = Math.min(1200, Math.max(420, margin.top + margin.bottom + ((stations.length - 1) * stationRowHeight)));
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;

  const scaleX = (minute) => margin.left + ((minute - startMinutes) / totalMinutes) * plotWidth;
  const scaleY = (distance) => (
    margin.top + (totalDistance === 0 ? 0 : (distance / totalDistance) * plotHeight)
  );

  const gridCount = Math.floor(totalMinutes / gridStepMinutes) + 1;
  const gridMarkup = Array.from({ length: gridCount }, (_, step) => {
    const minute = startMinutes + (step * gridStepMinutes);
    const xPos = scaleX(minute);
    const isLabelMark = minute % labelStepMinutes === 0;
    const isHalfHourMark = minute % labelStepMinutes === 0;
    const isHourMark = minute % 60 === 0;
    const gridStroke = isHourMark ? '#d4dae3' : isHalfHourMark ? '#dfe4ea' : '#edf0f4';
    const gridStrokeWidth = isHourMark || isHalfHourMark ? '1.5' : '1';
    return [
      `<line x1="${xPos}" y1="${margin.top}" x2="${xPos}" y2="${margin.top + plotHeight}" stroke="${gridStroke}" stroke-width="${gridStrokeWidth}"/>`,
      isLabelMark
        ? [
          `<text x="${xPos}" y="${margin.top - 8}" text-anchor="middle" fill="#a4afbc" font-family="DM Mono" font-size="10">${formatTime(minute)}</text>`,
          `<text x="${xPos}" y="${height - 16}" text-anchor="middle" fill="#a4afbc" font-family="DM Mono" font-size="10">${formatTime(minute)}</text>`,
        ].join('')
        : '',
    ].join('');
  });

  const stationMarkup = stations.map((station) => {
    const yPos = scaleY(station.distance);
    const platformLine = station.tracks > 1
      ? `<line x1="${margin.left}" y1="${yPos}" x2="${width - margin.right}" y2="${yPos}" stroke="#edf0f4" stroke-width="1"/>`
      : '';
    return [
      platformLine,
      `<text x="${margin.left - 24}" y="${yPos + 4}" text-anchor="end" fill="#667489" font-family="Manrope" font-size="11" font-weight="600">${escapeHtml(station.name)}</text>`,
    ].join('');
  });

  const trainMarkup = series.map(({ color, points }) => {
    const polylineCoords = points
      .flatMap(({ station, arrivalMinute, departureMinute }) => {
        const yPos = scaleY(station.distance);
        return [`${scaleX(arrivalMinute)},${yPos}`, `${scaleX(departureMinute)},${yPos}`];
      })
      .join(' ');

    const markers = points.map(({ station, row, arrivalMinute, departureMinute }) => {
      const xStart = scaleX(arrivalMinute);
      const xEnd = scaleX(departureMinute);
      const yPos = scaleY(station.distance);
      const dwellBar = xEnd - xStart > 1
        ? `<line x1="${xStart}" y1="${yPos}" x2="${xEnd}" y2="${yPos}" stroke="${color}" stroke-opacity=".35" stroke-width="5" stroke-linecap="round"/>`
        : '';
      const stopDot = row.stop
        ? `<circle cx="${xStart}" cy="${yPos}" r="4" fill="#fff" stroke="${color}" stroke-width="2"/>`
        : '';
      return `${dwellBar}${stopDot}`;
    }).join('');

    const origin = points[0];
    const terminus = points[points.length - 1];
    const originMarker = `<path data-endpoint="origin" d="M ${scaleX(origin.arrivalMinute)} ${scaleY(origin.station.distance) - 6} L ${scaleX(origin.arrivalMinute) + 6} ${scaleY(origin.station.distance) + 5} L ${scaleX(origin.arrivalMinute) - 6} ${scaleY(origin.station.distance) + 5} Z" fill="${color}" stroke="#fff" stroke-width="1.5"/>`;
    const terminusMarker = `<rect data-endpoint="terminus" x="${scaleX(terminus.arrivalMinute) - 5}" y="${scaleY(terminus.station.distance) - 5}" width="10" height="10" rx="1" fill="${color}" stroke="#fff" stroke-width="1.5"/>`;

    return [
      `<polyline points="${polylineCoords}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`,
      markers,
      originMarker,
      terminusMarker,
    ].join('');
  });
  const trackAxisX = margin.left - 12;
  const trackSpacing = 3;

  const sectionTracksMarkup = stations.slice(0, -1).map((station, index) => {
    const nextStation = stations[index + 1];
    const y1 = scaleY(station.distance);
    const y2 = scaleY(nextStation.distance);
    const trackCount = station.sectionTracks ?? 2;
    const separatorCount = trackCount - 1;
    const startOffset = -((separatorCount - 1) * trackSpacing) / 2;

    return Array.from({ length: separatorCount }, (_, separatorIndex) => {
      const xPos = trackAxisX + startOffset + (separatorIndex * trackSpacing);
      return `<line x1="${xPos}" y1="${y1}" x2="${xPos}" y2="${y2}" stroke="#0d9f91" stroke-width="1.5"/>`;
    }).join('');
  });
  const baseline = `<line x1="${margin.left}" y1="${margin.top}" x2="${width - margin.right}" y2="${margin.top}" stroke="#cfd6df" stroke-width="1"/>`;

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