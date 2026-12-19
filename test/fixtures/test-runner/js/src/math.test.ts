import { describe, it, expect, test } from 'vitest';
import { add } from './math';

describe('math', () => {
  it('adds', () => {
    expect(add(1, 2)).toBe(3);
  });

  it('adds negatives', () => {
    expect(add(-1, -2)).toBe(-4);
  });

  describe('nested', () => {
    test.skip('skipped one', () => {});
  });
});

test.each([[1, 1, 2]])('add(%i, %i) -> %i', (a, b, c) => {
  expect(add(a, b)).toBe(c);
});
