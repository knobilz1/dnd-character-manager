import { describe, it, expect } from 'vitest';
import type { Character } from '../types';
import { applyConditionText, readCondition, sameCondition } from './conditionNames';
import { conditionsCausing } from '../data/conditionEffects';
import { useCharacterStore } from '../store/useCharacterStore';

/** Only the two fields these functions read; a full character adds nothing here. */
const who = (conditions: string[], exhaustionLevel = 0) =>
  ({ conditions, exhaustionLevel }) as unknown as Character;
const labels = (text: string) => {
  const r = readCondition(text);
  return r?.kind === 'labels' ? r.labels : r;
};

describe('reading a condition the way a DM writes it', () => {
  it('finds the official condition by its leading word, qualifier or not', () => {
    expect(labels(' POISONED ')).toEqual(['Poisoned']);
    expect(labels('frightened of the ogre')).toEqual(['Frightened']);
    expect(labels('grappled by the ogre')).toEqual(['Grappled']);
    expect(labels('knocked prone')).toEqual(['Prone']);
    expect(labels('knocked out')).toEqual(['Unconscious']);
    expect(labels('falls unconscious')).toEqual(['Unconscious']);
    expect(labels('Paralysed')).toEqual(['Paralyzed']);
    expect(labels('blind')).toEqual(['Blinded']);
  });

  it('never reads a condition out of the middle of a phrase', () => {
    // Heroism makes you immune to being frightened; that must not make you Frightened.
    expect(labels('Heroism (immune to frightened)')).toEqual(['Heroism (immune to frightened)']);
    expect(labels('Blindsight')).toEqual(['Blindsight']);
  });

  it('splits "poisoned and prone", but not a qualifier that happens to say "and"', () => {
    expect(labels('poisoned and prone')).toEqual(['Poisoned', 'Prone']);
    expect(labels('Restrained, prone')).toEqual(['Restrained', 'Prone']);
    expect(labels('blinded by smoke and ash')).toEqual(['Blinded']);
  });

  it('keeps anything else in the DM\'s words, capitalised and not a whole paragraph', () => {
    expect(labels('blessed')).toEqual(['Blessed']);
    expect(labels("hunter's mark")).toEqual(["Hunter's mark"]);
    const long = labels('cursed by the hag so that every mirror shows a stranger and the cat hisses at them');
    expect((long as string[])[0].length).toBeLessThanOrEqual(60);
    expect(readCondition('   ')).toBeNull();
  });

  it('reads exhaustion as a level change, never a list entry', () => {
    expect(readCondition('exhaustion')).toEqual({ kind: 'exhaustion', by: 1 });
    expect(readCondition('Exhausted')).toEqual({ kind: 'exhaustion', by: 1 });
    expect(readCondition('2 levels of exhaustion')).toEqual({ kind: 'exhaustion', by: 2 });
    expect(readCondition('exhaustion (level 3)')).toEqual({ kind: 'exhaustion', set: 3, by: 0 });
    expect(readCondition('Exhaustion 2')).toEqual({ kind: 'exhaustion', set: 2, by: 0 });
    // "Immune to exhaustion" is an effect someone has, not exhaustion.
    expect(labels('Immune to exhaustion')).toEqual(['Immune to exhaustion']);
  });
});

describe('telling whether two names are the same effect', () => {
  it('allows an inflection and a longer version that starts the same way', () => {
    expect(sameCondition('Bless', 'Blessed')).toBe(true);
    expect(sameCondition('Haste', 'hasted')).toBe(true);
    expect(sameCondition("Hunter's Mark", 'hunters mark (from Kael)')).toBe(true);
    expect(sameCondition("Hunter's Mark", "Hunter's Mark from Kael")).toBe(true);
    expect(sameCondition('Prone', 'knocked prone')).toBe(true);
  });

  it('does not join different effects that merely share letters', () => {
    expect(sameCondition('Hex', "Hexblade's Curse")).toBe(false);
    expect(sameCondition('Protection from Evil', 'Protection from Energy')).toBe(false);
    expect(sameCondition('Frightened', 'Fearless')).toBe(false);
    expect(sameCondition('Poisoned', 'Poison resistance')).toBe(false);
  });
});

describe('applying it to a character', () => {
  it('adds once, under the first name it was given', () => {
    const a = applyConditionText(who(['Bless']), 'Blessed', true);
    expect(a.character.conditions).toEqual(['Bless']);
    expect(a.said).toBe('now Blessed');
    expect(applyConditionText(who(['Prone']), 'knocked prone', true).character.conditions).toEqual(['Prone']);
  });

  it('removes by any name for it, and only that', () => {
    const r = applyConditionText(who(['Frightened', 'Blessed (by Aldo)', "Hexblade's Curse"]), 'bless', false);
    expect(r.character.conditions).toEqual(['Frightened', "Hexblade's Curse"]);
    expect(r.said).toBe('no longer Blessed (by Aldo)');
    expect(applyConditionText(who(['Frightened']), 'frightened of the ogre', false).character.conditions).toEqual([]);
  });

  it('moves exhaustion within 0–6, a long rest\'s removal taking one level off', () => {
    expect(applyConditionText(who([], 5), '2 levels of exhaustion', true).character.exhaustionLevel).toBe(6);
    expect(applyConditionText(who([], 3), 'exhaustion', false).character.exhaustionLevel).toBe(2);
    expect(applyConditionText(who([], 0), 'exhaustion', false).character.exhaustionLevel).toBe(0);
    expect(applyConditionText(who([], 1), 'exhaustion level 3', true).character.exhaustionLevel).toBe(3);
    expect(applyConditionText(who([], 1), 'exhaustion', true).character.conditions).toEqual([]);
  });

  it('gives a tracked effect no rules: only the official conditions change rolls', () => {
    expect(conditionsCausing(['Blessed', 'Prone'], 'disadvAttacks')).toEqual(['Prone']);
  });

  it('lets a player type one in on their sheet, read the same way', () => {
    useCharacterStore.setState({ character: who(['Prone'], 0) });
    const { addConditionText } = useCharacterStore.getState();
    addConditionText('poisoned');
    addConditionText("Hunter's Mark");
    addConditionText('exhaustion');
    addConditionText('knocked prone');
    const c = useCharacterStore.getState().character!;
    expect(c.conditions).toEqual(['Prone', 'Poisoned', "Hunter's Mark"]);
    expect(c.exhaustionLevel).toBe(1);
    useCharacterStore.setState({ character: null });
  });
});
