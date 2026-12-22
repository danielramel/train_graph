import {
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
  MAX_TRACKS,
  MIN_ACCELERATION,
  MIN_DECELERATION,
  MIN_TRACKS,
} from './constants.js';

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/**
 * @param {unknown} value
 * @returns {value is string}
 */
export const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
/**
 * @param {unknown} value
 * @returns {value is number}
 */
export const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @returns {value is number}
 */
export const isIntegerInRange = (value, min, max) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** @param {unknown} value @returns {value is number} */
export const isValidTracks = (value) => isIntegerInRange(value, MIN_TRACKS, MAX_TRACKS);
/** @param {unknown} value @returns {value is number | undefined} */
export const isValidSectionTracks = (value) => typeof value === 'undefined' || isValidTracks(value);
/** @param {unknown} value @returns {value is string} */
export const isValidGroupName = (value) => isNonEmptyString(value);
/** @param {unknown} value @returns {value is number} */
export const isValidServiceCount = (value) => isIntegerInRange(value, 1, MAX_GROUP_SERVICES);
/** @param {unknown} value @returns {value is number} */
export const isValidIntervalMinutes = (value) => isIntegerInRange(value, 1, MAX_GROUP_INTERVAL_MINUTES);
/** @param {unknown} value @returns {value is number} */
export const isValidAcceleration = (value) => isFiniteNumber(value) && value >= MIN_ACCELERATION;
/** @param {unknown} value @returns {value is number} */
export const isValidDeceleration = (value) => isFiniteNumber(value) && value >= MIN_DECELERATION;
