import { DEFAULT_ACCELERATION, DEFAULT_DECELERATION } from './constants.js';

const DWELL_TIME_SECONDS = 30.0;

/**
 * @param {number} distance
 * @param {number} acceleration
 * @param {number} deceleration
 * @returns {number}
 */
const triangularTravelTime = (distance, acceleration, deceleration) => {
  if (acceleration > 0 && deceleration > 0) {
    const peakSpeed = Math.sqrt(
      (2 * distance * acceleration * deceleration) / (acceleration + deceleration),
    );
    return (peakSpeed / acceleration) + (peakSpeed / deceleration);
  }
  if (acceleration > 0) {
    const peakSpeed = Math.sqrt(2 * distance * acceleration);
    return peakSpeed / acceleration;
  }
  if (deceleration > 0) {
    const peakSpeed = Math.sqrt(2 * distance * deceleration);
    return peakSpeed / deceleration;
  }
  throw new RangeError('Cannot calculate travel time without acceleration or deceleration');
};

/**
 * @param {number} totalDistanceKm
 * @param {number} maxSpeedKmh
 * @param {number} [stops]
 * @param {boolean} [movingStart]
 * @param {boolean} [movingEnd]
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @returns {number}
 */
export const calculateTravelTimeSeconds = (
  totalDistanceKm,
  maxSpeedKmh,
  stops = 0,
  movingStart = false,
  movingEnd = false,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
) => {
  const vMax = maxSpeedKmh / 3.6;
  if (!(vMax > 0)) throw new RangeError('Invalid section speed');
  if (!(acceleration > 0) || !(deceleration > 0)) {
    throw new RangeError('Acceleration and deceleration must be positive');
  }

  const sections = stops + 1;
  const sectionDistance = (totalDistanceKm * 1000.0) / sections;

  const standardDAccel = (vMax ** 2) / (2 * acceleration);
  const standardTAccel = vMax / acceleration;
  const standardDDecel = (vMax ** 2) / (2 * deceleration);
  const standardTDecel = vMax / deceleration;

  let totalTimeSeconds = 0.0;

  for (let index = 0; index < sections; index += 1) {
    const dAccel = index === 0 && movingStart ? 0.0 : standardDAccel;
    const tAccel = index === 0 && movingStart ? 0.0 : standardTAccel;
    const dDecel = index === sections - 1 && movingEnd ? 0.0 : standardDDecel;
    const tDecel = index === sections - 1 && movingEnd ? 0.0 : standardTDecel;

    const dCruise = sectionDistance - dAccel - dDecel;

    if (dCruise < 0) {
      const segmentAcceleration = dAccel > 0 ? acceleration : 0;
      const segmentDeceleration = dDecel > 0 ? deceleration : 0;
      totalTimeSeconds += triangularTravelTime(sectionDistance, segmentAcceleration, segmentDeceleration);
    } else {
      const tCruise = dCruise / vMax;
      totalTimeSeconds += tAccel + tCruise + tDecel;
    }
  }

  totalTimeSeconds += stops * DWELL_TIME_SECONDS;

  return totalTimeSeconds;
};

/**
 * @param {number} distanceKm
 * @param {number} maxSpeedKmh
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {boolean} [movingStart]
 * @param {boolean} [movingEnd]
 * @param {number} [stops]
 * @returns {import('./types.js').RunningTimeDetails}
 */
export const calculateSectionRunningTime = (
  distanceKm,
  maxSpeedKmh,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  movingStart = false,
  movingEnd = false,
  stops = 0,
) => {
  if (!(distanceKm > 0)) return { minutes: 1, seconds: 0 };
  const normalizedStops = Math.max(0, Math.round(stops));
  const totalSeconds = calculateTravelTimeSeconds(
    distanceKm,
    maxSpeedKmh,
    normalizedStops,
    movingStart,
    movingEnd,
    acceleration,
    deceleration,
  );
  return {
    minutes: Math.max(1, Math.ceil(totalSeconds / 60)),
    seconds: totalSeconds,
  };
};

/**
 * @param {number} distanceKm
 * @param {number} maxSpeedKmh
 * @param {number} [acceleration]
 * @param {number} [deceleration]
 * @param {boolean} [movingStart]
 * @param {boolean} [movingEnd]
 * @param {number} [stops]
 * @returns {number}
 */
export const calculateSectionRunningTimeMinutes = (
  distanceKm,
  maxSpeedKmh,
  acceleration = DEFAULT_ACCELERATION,
  deceleration = DEFAULT_DECELERATION,
  movingStart = false,
  movingEnd = false,
  stops = 0,
) => (
  calculateSectionRunningTime(
    distanceKm,
    maxSpeedKmh,
    acceleration,
    deceleration,
    movingStart,
    movingEnd,
    stops,
  ).minutes
);
