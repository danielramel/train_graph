import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTrainGraph, TRAIN_COLORS } from '../public/src/graph.js';
import { expandTrainGroups } from '../public/src/domain.js';
import { buildFixtureNetwork, fixtureRoute } from './helpers.js';

test('train graph colors individual trains instead of sharing one color per group', () => {
  const network = buildFixtureNetwork();
  const services = expandTrainGroups(network.trainGroups);
  const graph = buildTrainGraph(network, fixtureRoute(), services);

  const trainStrokes = new Set(
    [...graph.markup.matchAll(/<polyline [^>]*stroke="(#[0-9a-f]{6})"/g)]
      .map((match) => match[1])
      .filter((color) => TRAIN_COLORS.includes(color)),
  );

  assert.equal(services.length, 3);
  assert.equal(trainStrokes.size, services.length);
});
