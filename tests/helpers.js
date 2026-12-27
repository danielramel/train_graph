import { addSection, addStation, addTrainGroup } from '../public/src/domain.js';

/**
 * Build a small three-station network with one train group covering two sections.
 * @returns {import('../public/src/types.js').Network}
 */
export const buildFixtureNetwork = () => {
  /** @type {import('../public/src/types.js').Network} */
  let network = { name: 'Test network', stations: [], sections: [], trainGroups: [] };
  network = addStation(network, { id: 'a', name: 'Alpha', tracks: 2, lines: ['1'] });
  network = addStation(network, { id: 'b', name: 'Beta', tracks: 2, lines: ['1'] });
  network = addStation(network, { id: 'c', name: 'Gamma', tracks: 2, lines: ['1'] });
  network = addSection(network, {
    id: 'ab',
    fromStationId: 'a',
    toStationId: 'b',
    distanceKm: 10,
    speedKmh: 100,
    tracks: 2,
  });
  network = addSection(network, {
    id: 'bc',
    fromStationId: 'b',
    toStationId: 'c',
    distanceKm: 20,
    speedKmh: 100,
    tracks: 2,
  });
  network = addTrainGroup(network, {
    id: 't1',
    name: 'RE1',
    startTime: '08:00',
    serviceCount: 3,
    intervalMinutes: 30,
    route: [
      { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
      { sectionId: 'bc', fromStationId: 'b', toStationId: 'c' },
    ],
  });
  return network;
};

/** @returns {import('../public/src/types.js').PathLeg[]} */
export const fixtureRoute = () => [
  { sectionId: 'ab', fromStationId: 'a', toStationId: 'b' },
  { sectionId: 'bc', fromStationId: 'b', toStationId: 'c' },
];
