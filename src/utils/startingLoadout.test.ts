import { describe, expect, it } from 'vitest';
import { buildStartingLoadout } from './startingLoadout';
import { getClassStartingEquipment } from '../data/startingEquipment';
import { rollRandomCharacter } from './randomCharacter';
import { ALL_BACKGROUNDS } from '../data/backgrounds';
import type { BookId } from '../types';

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

let n = 0;
const testId = () => `test-${++n}`;

describe('buildStartingLoadout', () => {
  it('a fighter with every choice made walks out with gear, not an empty pack', () => {
    const eq = getClassStartingEquipment('fighter')!;
    const choices: Record<number, number> = {};
    eq.choices.forEach((_, i) => { choices[i] = 0; });
    const loadout = buildStartingLoadout('fighter', 'soldier', choices, false, testId);
    expect(loadout.inventory.length).toBeGreaterThan(0);
    expect(loadout.inventory.some(i => i.source === 'class')).toBe(true);
    expect(loadout.inventory.some(i => i.source === 'background')).toBe(true);
  });

  it("background gold lands in gp, not as an inventory item called '15 gp'", () => {
    const loadout = buildStartingLoadout('fighter', 'criminal', {}, false, testId);
    expect(loadout.coins.gp).toBeGreaterThan(0);
    expect(loadout.inventory.some(i => /^\d+\s*gp$/i.test(i.name))).toBe(false);
  });

  it('takeGold skips the class package but keeps the background kit', () => {
    const eq = getClassStartingEquipment('fighter')!;
    const choices: Record<number, number> = {};
    eq.choices.forEach((_, i) => { choices[i] = 0; });
    const loadout = buildStartingLoadout('fighter', 'soldier', choices, true, testId);
    expect(loadout.inventory.every(i => i.source === 'background')).toBe(true);
  });
});

describe('rollRandomCharacter equips the character', () => {
  it('every rolled character has an answer for every class equipment choice, and real gold', () => {
    const books: BookId[] = ['PHB'];
    for (let seed = 1; seed <= 10; seed++) {
      const r = rollRandomCharacter(books, seeded(seed))!;
      const eq = getClassStartingEquipment(r.classId);
      for (let i = 0; i < (eq?.choices.length ?? 0); i++) {
        expect(r.equipmentChoices[i], `choice ${i} for ${r.classId}`).toBeGreaterThanOrEqual(0);
        expect(r.equipmentChoices[i]).toBeLessThan(eq!.choices[i].options.length);
      }
      const loadout = buildStartingLoadout(r.classId, r.backgroundId, r.equipmentChoices, false, testId);
      expect(loadout.inventory.length).toBeGreaterThan(0);
      // "and real gold" was in this test's NAME but never asserted, which is how generated
      // characters shipped broke: 24 backgrounds phrase their coin as "a belt pouch
      // containing 10 gp" and the old bare-"N gp" parser scored every one of them as 0.
      const total = Object.values(loadout.coins).reduce((a, b) => a + b, 0);
      expect(total, `${r.classId}/${r.backgroundId} got no coin`).toBeGreaterThan(0);
    }
  });
});

describe('coin parsing across every background', () => {
  it('no background whose kit names coin hands out zero', () => {
    const broke: string[] = [];
    for (const b of ALL_BACKGROUNDS) {
      // Only backgrounds that actually name coin — "N <denom>" that is not a "worth N gp"
      // price tag on an object.
      const namesCoin = b.equipment.some(e => /(^|[^a-z])(\d+)\s*(cp|sp|ep|gp|pp|gold|silver|copper|platinum)\b/i.test(e)
        && !/worth\s+\d+\s*(cp|sp|ep|gp|pp)/i.test(e));
      if (!namesCoin) continue;
      const loadout = buildStartingLoadout(undefined, b.id, {}, false, testId);
      const total = Object.values(loadout.coins).reduce((a, x) => a + x, 0);
      if (total === 0) broke.push(b.id);
    }
    expect(broke, `backgrounds that lost their coin: ${broke.join(', ')}`).toEqual([]);
  });

  it('a valuable priced in gp is an item, not money', () => {
    // tob-coastal-fisherman: "a freshly-caught prize catch worth 5 gp" + "a belt pouch
    // containing 5 gp". The catch is a fish, not five gold pieces.
    const l = buildStartingLoadout(undefined, 'tob-coastal-fisherman', {}, false, testId);
    expect(l.coins.gp).toBe(5);
    expect(l.inventory.some(i => /prize catch/i.test(i.name))).toBe(true);
  });

  it("splits '5 gp and a gem worth 10 gp' into coin plus the gem", () => {
    const l = buildStartingLoadout(undefined, 'scag-clan-crafter', {}, false, testId);
    expect(l.coins.gp).toBe(5);
    expect(l.inventory.some(i => /^a gem worth 10 gp$/i.test(i.name))).toBe(true);
  });

  it('keeps non-gold denominations in their own column', () => {
    // xgte-haunted-one carries 1 sp — rounding it into gp would invent 0 or 1 gp.
    const l = buildStartingLoadout(undefined, 'xgte-haunted-one', {}, false, testId);
    expect(l.coins.sp).toBe(1);
    expect(l.coins.gp).toBe(0);
  });

  it('drops the pouch wrapper but never a real item', () => {
    const l = buildStartingLoadout(undefined, 'tob-pirate', {}, false, testId);
    expect(l.coins.gp).toBe(15);
    expect(l.inventory.some(i => /pouch containing/i.test(i.name))).toBe(false);
    expect(l.inventory.some(i => /grappling hook/i.test(i.name))).toBe(true);
  });
});

