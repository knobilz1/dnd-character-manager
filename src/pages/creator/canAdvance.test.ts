import { describe, it, expect } from 'vitest';
import { canAdvance } from './CreatorPage';
import { getClassStartingEquipment } from '../../data/startingEquipment';

const assigned = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 };

describe('canAdvance: ability-scores', () => {
  /** The actual bug: rolling zeroes all six so the player can assign the rolled
   *  values, and the old check was `!!draft.baseAbilityScores` — always true,
   *  since INITIAL_DRAFT seeds the object. A player who rolled and forgot to
   *  assign could walk to the end and create a character with 0 in every stat. */
  it('blocks a rolled-but-unassigned spread', () => {
    expect(canAdvance('ability-scores', {
      baseAbilityScores: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
    })).toBe(false);
  });

  it('blocks a partially assigned spread', () => {
    expect(canAdvance('ability-scores', {
      baseAbilityScores: { ...assigned, cha: 0 },
    })).toBe(false);
  });

  it('allows a fully assigned spread', () => {
    expect(canAdvance('ability-scores', { baseAbilityScores: assigned })).toBe(true);
  });

  /** 4d6-drop-lowest bottoms out at 3 and point buy at 8, so the floor must never
   *  reject a legal roll — only genuinely unassigned zeros. */
  it('allows the worst legal roll', () => {
    expect(canAdvance('ability-scores', {
      baseAbilityScores: { str: 3, dex: 3, con: 3, int: 3, wis: 3, cha: 3 },
    })).toBe(true);
  });

  it('blocks a missing or short scores object', () => {
    expect(canAdvance('ability-scores', {})).toBe(false);
    expect(canAdvance('ability-scores', { baseAbilityScores: { str: 15, dex: 14 } })).toBe(false);
  });
});

describe('canAdvance: other gates still behave', () => {
  it('books needs at least one enabled book', () => {
    expect(canAdvance('books', { enabledBooks: [] })).toBe(false);
    expect(canAdvance('books', { enabledBooks: ['PHB'] })).toBe(true);
  });

  it('class needs a class at level 1 or higher', () => {
    expect(canAdvance('class', { classes: [] })).toBe(false);
    expect(canAdvance('class', { classes: [{ classId: 'bard', level: 0 }] })).toBe(false);
    expect(canAdvance('class', { classes: [{ classId: 'bard', level: 1 }] })).toBe(true);
  });

  it('review needs a non-blank name', () => {
    expect(canAdvance('review', { name: '   ' })).toBe(false);
    expect(canAdvance('review', { name: 'Mira' })).toBe(true);
  });
});

describe('canAdvance: equipment', () => {
  const fighter = { classes: [{ classId: 'fighter', level: 1 }] };
  const groups = getClassStartingEquipment('fighter')!.choices.length;
  const allPicked = Object.fromEntries(Array.from({ length: groups }, (_, i) => [i, 0]));

  it('blocks while any choice group is unanswered', () => {
    expect(canAdvance('equipment', { ...fighter })).toBe(false);
    const missingLast = { ...allPicked };
    delete missingLast[groups - 1];
    expect(canAdvance('equipment', { ...fighter, equipmentChoices: missingLast })).toBe(false);
  });

  it('allows once every group has a pick', () => {
    expect(canAdvance('equipment', { ...fighter, equipmentChoices: allPicked })).toBe(true);
  });

  it('allows option 0 — a falsy index is still a pick', () => {
    expect(groups).toBeGreaterThan(0);
    expect(canAdvance('equipment', { ...fighter, equipmentChoices: allPicked })).toBe(true);
  });

  it('skips the gate when taking gold instead', () => {
    expect(canAdvance('equipment', { ...fighter, equipmentTakeGold: true })).toBe(true);
  });

  it('does not block a class with no equipment data', () => {
    expect(canAdvance('equipment', { classes: [{ classId: 'nonesuch', level: 1 }] })).toBe(true);
  });
});

describe('canAdvance: race ability increase', () => {
  it('blocks a flexible-ASI race until the increases are assigned', () => {
    // aarakocra offers +2/+1 or +1/+1/+1 and grants nothing on its own.
    expect(canAdvance('race', { raceId: 'aarakocra' })).toBe(false);
    // A half-made choice is not a choice: +2 alone matches no legal distribution.
    expect(canAdvance('race', { raceId: 'aarakocra', racialAbilityChoice: { str: 2 } })).toBe(false);
  });

  it('allows once a full distribution is assigned', () => {
    expect(canAdvance('race', { raceId: 'aarakocra', racialAbilityChoice: { dex: 2, wis: 1 } })).toBe(true);
    expect(canAdvance('race', { raceId: 'aarakocra', racialAbilityChoice: { dex: 1, wis: 1, con: 1 } })).toBe(true);
  });

  it('never blocks a fixed-ASI race, or a 2024 species that grants none', () => {
    expect(canAdvance('race', { raceId: 'human' })).toBe(true);
    expect(canAdvance('race', { raceId: 'nonesuch' })).toBe(true); // unknown id can't be judged
  });
});

describe('canAdvance: background ability increase (PHB 2024)', () => {
  it('blocks a 2024 background until the increases are assigned', () => {
    expect(canAdvance('background', { backgroundId: 'acolyte-2024' })).toBe(false);
    expect(canAdvance('background', {
      backgroundId: 'acolyte-2024', backgroundAbilityChoice: { wis: 2 },
    })).toBe(false);
  });

  it('allows once a full distribution is assigned', () => {
    expect(canAdvance('background', {
      backgroundId: 'acolyte-2024', backgroundAbilityChoice: { wis: 2, int: 1 },
    })).toBe(true);
    expect(canAdvance('background', {
      backgroundId: 'acolyte-2024', backgroundAbilityChoice: { wis: 1, int: 1, cha: 1 },
    })).toBe(true);
  });

  it('never blocks a 2014 background, which grants no increase of its own', () => {
    expect(canAdvance('background', { backgroundId: 'acolyte' })).toBe(true);
    expect(canAdvance('background', { backgroundId: 'nonesuch' })).toBe(true);
  });
});

