import {
  MAX_GROUP_INTERVAL_MINUTES,
  MAX_GROUP_SERVICES,
  MAX_TRACKS,
  MIN_ACCELERATION,
  MIN_DECELERATION,
  MIN_TRACKS,
} from './constants.js';

export const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
export const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
export const isIntegerInRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

export const isValidTracks = (value) => isIntegerInRange(value, MIN_TRACKS, MAX_TRACKS);
export const isValidSectionTracks = (value) => typeof value === 'undefined' || isValidTracks(value);
export const isValidGroupName = (value) => isNonEmptyString(value);
export const isValidServiceCount = (value) => isIntegerInRange(value, 1, MAX_GROUP_SERVICES);
export const isValidIntervalMinutes = (value) => isIntegerInRange(value, 1, MAX_GROUP_INTERVAL_MINUTES);
export const isValidAcceleration = (value) => isFiniteNumber(value) && value >= MIN_ACCELERATION;
export const isValidDeceleration = (value) => isFiniteNumber(value) && value >= MIN_DECELERATION;
