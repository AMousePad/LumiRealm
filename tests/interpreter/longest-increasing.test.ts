import { expect, test } from 'bun:test';
import { longestIncreasingPositions } from '../../src/interpreter/lua-message-data.js';

test('keeps the most rows that are already in order', () => {
  const cases: [(number | undefined)[], number][] = [[[], 0], [[undefined], 0], [[0, 1, 2], 3], [[2, 1, 0], 1], [[3, 0, undefined, 1, 2], 3], [[1, 0, 3, 2, 5, 4], 3]];
  for (const [values, length] of cases) {
    const positions = longestIncreasingPositions(values);
    expect(positions).toHaveLength(length);
    const picked = positions.map(position => values[position]!);
    expect(picked).toEqual([...picked].sort((a, b) => a - b));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  }
});
