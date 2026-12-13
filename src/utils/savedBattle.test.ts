import { describe, it, expect } from 'vitest';
import { serializeBattle, parseSavedBattle, RESUMED_FIGHT_NOTE } from './savedBattle';
import { buildTurnPrompt } from './dmPrompt';
import type { BattleLog, PlacedEffect } from './dmActions';

const fight: BattleLog = {
  round: 3,
  active: 'Ogre',
  initiative: ['Mira', 'Ogre', 'Goblin 1'],
  environment: 'Rain; the bridge planks are slick.',
  combatants: [
    { name: 'Mira', side: 'party', hp: 'bloodied', coord: { q: 2, r: 4 } },
    { name: 'Ogre', side: 'enemy', hp: '31/59', conditions: ['prone'], creature: 'Ogre', coord: { q: 5, r: 4 } },
    { name: 'Goblin 1', side: 'enemy', hp: '7/7', notes: 'readied a shortbow shot at the door' },
  ],
};
const web: PlacedEffect = {
  id: 'fx1', name: 'Web', shape: 'cube', ft: 20, at: { q: 6, r: 3 }, castRound: 2, durationRounds: 600, family: 'web',
};

describe('saving an unfinished fight', () => {
  it('comes back exactly as it was saved, spell areas included', () => {
    const json = serializeBattle(fight, [web], new Date('2026-12-13T02:00:00Z'));
    const saved = parseSavedBattle(json);
    expect(saved?.battleLog).toEqual(fight);
    expect(saved?.placedEffects).toEqual([web]);
    expect(saved?.savedAt).toBe('2026-12-13T02:00:00.000Z');
  });

  it('saves nothing once no one is left in the fight', () => {
    expect(serializeBattle({ combatants: [] }, [])).toBeNull();
    expect(serializeBattle(null, [web])).toBeNull();
  });

  it('reads anything broken as "no saved fight" rather than throwing', () => {
    expect(parseSavedBattle(null)).toBeNull();
    expect(parseSavedBattle('')).toBeNull();
    expect(parseSavedBattle('{not json')).toBeNull();
    expect(parseSavedBattle(JSON.stringify({ version: 2, battleLog: fight }))).toBeNull();
    expect(parseSavedBattle(JSON.stringify({ version: 1, battleLog: { combatants: [{ hp: 'no name' }] } }))).toBeNull();
  });

  it('drops a bad spell area without losing the fight', () => {
    const json = JSON.stringify({ version: 1, battleLog: fight, placedEffects: [web, { id: 'x', shape: 'blob' }] });
    const saved = parseSavedBattle(json);
    expect(saved?.battleLog.combatants).toHaveLength(3);
    expect(saved?.placedEffects).toEqual([web]);
  });

  it('cleans a combatant the same way a DM action would', () => {
    const json = JSON.stringify({ version: 1, battleLog: { combatants: [{ name: 'Ogre', side: 'villain', hp: '10/59' }] } });
    expect(parseSavedBattle(json)?.battleLog.combatants[0]).toEqual({ name: 'Ogre', hp: '10/59' });
  });
});

describe('the first turn back tells the DM it is resuming', () => {
  const base = { party: [], spokenText: 'Where were we?', battleMode: 'theater' as const, battleLog: fight };

  it('puts the note right before the battle log', () => {
    const prompt = buildTurnPrompt({ ...base, resumingFight: true });
    const noteAt = prompt.indexOf(RESUMED_FIGHT_NOTE);
    expect(noteAt).toBeGreaterThan(-1);
    expect(prompt.indexOf('Active battle log')).toBeGreaterThan(noteAt);
    expect(prompt).toContain('Round 3 · active: Ogre');
  });

  it('says nothing on an ordinary turn, or with no fight to resume', () => {
    expect(buildTurnPrompt(base)).not.toContain(RESUMED_FIGHT_NOTE);
    expect(buildTurnPrompt({ ...base, battleLog: null, resumingFight: true })).not.toContain(RESUMED_FIGHT_NOTE);
  });
});
