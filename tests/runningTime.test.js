import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateSectionRunningTime,
  calculateSectionRunningTimeMinutes,
  calculateTravelTimeSeconds,
} from '../public/src/runningTime.js';

test('travel time adds 30 seconds of dwell per intermediate stop', () => {
  assert.equal(calculateTravelTimeSeconds(0, 100, 0), 0);
  assert.equal(calculateTravelTimeSeconds(0, 100, 2), 60);
});

test('travel time validates speed and dynamics', () => {
  assert.throws(() => calculateTravelTimeSeconds(10, 0), RangeError);
  assert.throws(() => calculateTravelTimeSeconds(10, 100, 0, false, false, 0, 0.5), RangeError);
  assert.throws(() => calculateTravelTimeSeconds(10, 100, 0, false, false, 0.3, 0), RangeError);
});

test('a 100 km section at 100 km/h takes about an hour', () => {
  const seconds = calculateTravelTimeSeconds(100, 100);
  assert.ok(seconds > 3600 && seconds < 3750, `unexpected travel time ${seconds}s`);
});

test('section running time rounds up to whole minutes with a one-minute floor', () => {
  assert.deepEqual(calculateSectionRunningTime(0, 100), { minutes: 1, seconds: 0 });
  const short = calculateSectionRunningTime(2, 100);
  assert.equal(short.minutes, Math.max(1, Math.ceil(short.seconds / 60)));
  assert.ok(short.seconds > 0);
});

test('longer sections take at least as long and extra stops increase time', () => {
  const short = calculateSectionRunningTimeMinutes(5, 100);
  const long = calculateSectionRunningTimeMinutes(50, 100);
  assert.ok(long > short);
  assert.ok(calculateSectionRunningTimeMinutes(50, 100, undefined, undefined, false, false, 2) > long);
});

test('moving start/end does not increase running time', () => {
  const stopped = calculateTravelTimeSeconds(10, 100);
  const moving = calculateTravelTimeSeconds(10, 100, 0, true, true);
  assert.ok(moving < stopped);
});
