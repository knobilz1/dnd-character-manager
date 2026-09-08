import { describe, expect, it } from 'vitest';
import { remainingPool } from './steps/StepAbilityScores';
import type { AbilityKey } from '../../types';

const ARRAY = [15, 14, 13, 12, 10, 8];
const none: Record<AbilityKey, number> = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };

describe('remainingPool', () => {
  it('offers the whole set when nothing is assigned', () => {
    expect(remainingPool(ARRAY, none)).toEqual(ARRAY);
  });

  it('clearing a stat returns its value and spends nothing else', () => {
    // The bug this replaces: 8 doubled as the "unassigned" sentinel, so clearing ANY stat
    // wrote 8 into it and consumed the array's real 8. After one clear the 8 was unassignable.
    const assigned = { ...none, str: 15 };
    expect(remainingPool(ARRAY, assigned)).toEqual([14, 13, 12, 10, 8]);
    expect(remainingPool(ARRAY, { ...assigned, str: 0 })).toEqual(ARRAY);
  });

  it('retires duplicates one at a time, not all at once', () => {
    // 4d6 rolls repeat constantly; a filter-based pool would drop both 12s on the first pick.
    const rolls = [13, 12, 12, 10, 10, 8];
    expect(remainingPool(rolls, { ...none, str: 12 })).toEqual([13, 12, 10, 10, 8]);
    expect(remainingPool(rolls, { ...none, str: 12, dex: 12 })).toEqual([13, 10, 10, 8]);
  });

  it('empties once all six are placed', () => {
    expect(remainingPool(ARRAY, { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 })).toEqual([]);
  });
});
