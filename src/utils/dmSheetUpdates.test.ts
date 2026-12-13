import { describe, it, expect, beforeEach } from 'vitest';
import type { Character } from '../types';
import { useCreatorStore } from '../store/useCreatorStore';
import { useCharacterStore } from '../store/useCharacterStore';
import { applyDmActions, type DmActionSet } from './dmActions';
import {
  createDmUpdateLog, parseDmSheetUpdates, reapplyPendingDmUpdates, sheetChangesFromTurn,
  updatesAfter, type DmSheetUpdate,
} from './dmSheetUpdates';
import { applyDmUpdatesToOpenSheet } from './applyDmSheetUpdates';

/**
 * Reported: the DM's damage only ever changed the DM's copy. The player's sheet never
 * heard, and their next unrelated edit pushed full HP back over the DM's ruling. These
 * pin both halves: the change reaches the sheet, and an out-of-date push can't erase it.
 */

function build(name: string, patch: Partial<Character> = {}): Character {
  useCreatorStore.setState((s) => ({ draft: { ...s.draft,
    name, raceId: 'human',
    classes: [{ classId: 'fighter', level: 5, hitPointsRolled: [] }],
    backgroundId: 'acolyte',
    baseAbilityScores: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 },
  } }));
  const c = useCreatorStore.getState().finalize();
  if (!c) throw new Error('fixture failed');
  return { ...c, currentHP: 27, maxHP: 44, tempHP: 0, conditions: [], inspiration: false, ...patch };
}

/** The DM's whole path for one turn: apply to its copies, turn that into updates. */
function dmTurn(party: Character[], actions: DmActionSet, log = createDmUpdateLog('run1')) {
  const { updated } = applyDmActions(party, actions);
  const updates = sheetChangesFromTurn(actions, party, updated).map(({ name, changes }) => log.record(name, changes));
  return { updated, updates, log };
}

const open = (c: Character) => useCharacterStore.getState().load(c);
const sheet = () => useCharacterStore.getState().character!;

beforeEach(() => useCharacterStore.setState({ character: null, concentrationCheck: null }));

describe('what the DM changed, per character', () => {
  it('goes to the party member the DM meant, under their full name', () => {
    const party = [build('Mira Thorne'), build('Bo')];
    const { updates } = dmTurn(party, { damage: [{ name: 'Mira', amount: 12, type: 'fire' }], addCondition: [{ name: 'mira', condition: 'poisoned' }] });
    expect(updates).toHaveLength(1);
    expect(updates[0].name).toBe('Mira Thorne');
    expect(updates[0].changes).toEqual([
      { kind: 'damage', amount: 12, damageType: 'fire' },
      { kind: 'addCondition', condition: 'poisoned' },
    ]);
    expect(updates[0].seq).toBe(1);
  });

  it('sends nothing for a change that changed nothing, or an unknown name', () => {
    const party = [build('Bo', { conditions: ['Prone'] })];
    expect(dmTurn(party, { addCondition: [{ name: 'Bo', condition: 'prone' }] }).updates).toEqual([]);
    expect(dmTurn(party, { damage: [{ name: 'Nobody', amount: 5 }] }).updates).toEqual([]);
  });

  it('carries the amount the DM actually applied, clamped the same way', () => {
    const party = [build('Bo')];
    const { updates, updated } = dmTurn(party, { damage: [{ name: 'Bo', amount: 5000 }] });
    expect(updates[0].changes).toEqual([{ kind: 'damage', amount: 999 }]);
    expect(updated[0].currentHP).toBe(0);
  });

  it('leaves out HP changes the DM itself skipped because the copy had no HP', () => {
    const party = [build('Bo', { currentHP: undefined as unknown as number })];
    const { updates } = dmTurn(party, { damage: [{ name: 'Bo', amount: 5 }], addCondition: [{ name: 'Bo', condition: 'prone' }] });
    expect(updates[0].changes).toEqual([{ kind: 'addCondition', condition: 'prone' }]);
  });
});

describe('the update reaches the player\'s sheet', () => {
  it('applies through the sheet\'s own rules, says what happened, and moves the cursor', () => {
    const mira = build('Mira', { tempHP: 5 });
    open(mira);
    const { updates } = dmTurn([mira], { damage: [{ name: 'Mira', amount: 12 }] });
    const note = applyDmUpdatesToOpenSheet('Mira', updates);
    expect(sheet().tempHP).toBe(0);
    expect(sheet().currentHP).toBe(20); // 5 soaked by temp HP, 7 through
    expect(note).toBe('From the DM: 12 damage — HP 27 → 20');
    expect(sheet().dmSync).toEqual({ epoch: 'run1', seq: 1 });
  });

  it('ends up where the DM\'s copy is', () => {
    const mira = build('Mira', { tempHP: 3 });
    open(mira);
    const actions: DmActionSet = { damage: [{ name: 'Mira', amount: 9 }], heal: [{ name: 'Mira', amount: 4 }], addCondition: [{ name: 'Mira', condition: 'prone' }] };
    const { updated, updates } = dmTurn([mira], actions);
    applyDmUpdatesToOpenSheet('Mira', updates);
    expect(sheet().currentHP).toBe(updated[0].currentHP);
    expect(sheet().tempHP).toBe(updated[0].tempHP);
    expect(sheet().conditions).toEqual(['Prone']);
  });

  it('applies each update once, however many polls bring it', () => {
    open(build('Mira'));
    const { updates } = dmTurn([sheet()], { damage: [{ name: 'Mira', amount: 4 }] });
    applyDmUpdatesToOpenSheet('Mira', updates);
    expect(applyDmUpdatesToOpenSheet('Mira', updates)).toBeNull();
    expect(sheet().currentHP).toBe(23);
  });

  it('raises the concentration save and marks a death-save failure, as the sheet\'s own damage does', () => {
    open(build('Mira', { concentrationSpellId: 'bless' }));
    applyDmUpdatesToOpenSheet('Mira', dmTurn([sheet()], { damage: [{ name: 'Mira', amount: 30 }] }).updates);
    expect(useCharacterStore.getState().concentrationCheck).toEqual({ dc: 15, damage: 30 });

    open(build('Bo', { currentHP: 0 }));
    applyDmUpdatesToOpenSheet('Bo', dmTurn([sheet()], { damage: [{ name: 'Bo', amount: 3 }] }).updates);
    expect(sheet().deathSaves.failures).toBe(1);
  });

  it('hits the beast, not the druid, in Wild Shape', () => {
    const wolf = { name: 'Wolf', currentHp: 11, maxHp: 11 } as unknown as NonNullable<Character['activeWildShape']>;
    open(build('Fen', { activeWildShape: wolf }));
    const note = applyDmUpdatesToOpenSheet('Fen', dmTurn([sheet()], { damage: [{ name: 'Fen', amount: 4 }] }).updates);
    expect(sheet().activeWildShape?.currentHp).toBe(7);
    expect(sheet().currentHP).toBe(27);
    expect(note).toBe('From the DM: 4 damage — HP 11 → 7');
  });

  // PHB p.67 / SRD 5.1's own example: "take 10 damage in animal form and have only 1
  // hit point left, you revert and take 9 damage". The store used to drop the excess.
  it('carries the excess over to the druid when the beast drops to 0', () => {
    const wolf = { name: 'Wolf', currentHp: 11, maxHp: 11 } as unknown as NonNullable<Character['activeWildShape']>;
    open(build('Fen', { activeWildShape: wolf }));
    const note = applyDmUpdatesToOpenSheet('Fen', dmTurn([sheet()], { damage: [{ name: 'Fen', amount: 15 }] }).updates);
    expect(sheet().activeWildShape).toBeNull();
    expect(sheet().currentHP).toBe(23);
    expect(note).toBe('From the DM: 15 damage — Wild Shape dropped, HP 23 of 44');

    // Exactly to 0: the form ends and nothing is left over.
    open(build('Fen', { activeWildShape: wolf }));
    useCharacterStore.getState().damageWildShape(11);
    expect(sheet().activeWildShape).toBeNull();
    expect(sheet().currentHP).toBe(27);

    // The carried-over part is real damage: temp HP soaks it first.
    open(build('Fen', { activeWildShape: wolf, tempHP: 3 }));
    useCharacterStore.getState().damageWildShape(16);
    expect(sheet().tempHP).toBe(0);
    expect(sheet().currentHP).toBe(25);
  });

  it('asks for a concentration save when the beast is hit, at the DC of the whole hit', () => {
    const wolf = { name: 'Wolf', currentHp: 11, maxHp: 11 } as unknown as NonNullable<Character['activeWildShape']>;
    open(build('Fen', { activeWildShape: wolf, concentrationSpellId: 'moonbeam' }));
    useCharacterStore.getState().damageWildShape(4);
    expect(useCharacterStore.getState().concentrationCheck).toEqual({ dc: 10, damage: 4 });

    // 30 into a 7-HP wolf: one save for the 30, not a smaller one for the 23 that carried over.
    useCharacterStore.setState({ concentrationCheck: null });
    useCharacterStore.getState().damageWildShape(30);
    expect(sheet().currentHP).toBe(4);
    expect(useCharacterStore.getState().concentrationCheck).toEqual({ dc: 15, damage: 30 });

    // Not concentrating: no prompt.
    useCharacterStore.setState({ concentrationCheck: null });
    open(build('Fen', { activeWildShape: wolf }));
    useCharacterStore.getState().damageWildShape(4);
    expect(useCharacterStore.getState().concentrationCheck).toBeNull();
  });

  // Reported: "all conditions should be tracked". The DM's "blessed" used to be dropped
  // from the sheet — and then from the DM's own copy when the sheet synced back.
  it('tracks every condition and effect the DM names, exactly as the DM\'s copy does', () => {
    open(build('Mira', { conditions: ['Prone'], exhaustionLevel: 1 }));
    const { updated, updates } = dmTurn([sheet()], {
      addCondition: [
        { name: 'Mira', condition: 'frightened of the ogre' },
        { name: 'Mira', condition: 'blessed' },
        { name: 'Mira', condition: 'a level of exhaustion' },
      ],
      removeCondition: [{ name: 'Mira', condition: 'prone' }],
    });
    const note = applyDmUpdatesToOpenSheet('Mira', updates);
    expect(sheet().conditions).toEqual(['Frightened', 'Blessed']);
    expect(sheet().exhaustionLevel).toBe(2);
    // The two copies agree, so the player's next push changes nothing on the DM's side.
    expect(updated[0].conditions).toEqual(sheet().conditions);
    expect(updated[0].exhaustionLevel).toBe(sheet().exhaustionLevel);
    expect(note).toBe('From the DM: now Frightened, now Blessed, exhaustion 2, no longer Prone');

    // And it comes off again by the DM's shorter name for it.
    applyDmUpdatesToOpenSheet('Mira', dmTurn([sheet()], { removeCondition: [{ name: 'Mira', condition: 'Bless' }] }, createDmUpdateLog('run2')).updates);
    expect(sheet().conditions).toEqual(['Frightened']);
  });

  it('sets inspiration to what the DM said rather than flipping it', () => {
    open(build('Mira', { inspiration: true }));
    applyDmUpdatesToOpenSheet('Mira', dmTurn([build('Mira')], { inspiration: [{ name: 'Mira', value: true }] }).updates);
    expect(sheet().inspiration).toBe(true);
  });

  it('touches nothing when a different character is open', () => {
    open(build('Bo'));
    const updates = dmTurn([build('Mira')], { damage: [{ name: 'Mira', amount: 5 }] }).updates;
    expect(applyDmUpdatesToOpenSheet('Mira', updates)).toBeNull();
    expect(applyDmUpdatesToOpenSheet('Bo', updates)).toBeNull();
    expect(sheet().currentHP).toBe(27);
  });

  it('takes a restarted DM\'s updates even though their numbers start again', () => {
    open(build('Mira', { dmSync: { epoch: 'run1', seq: 40 } }));
    applyDmUpdatesToOpenSheet('Mira', dmTurn([sheet()], { damage: [{ name: 'Mira', amount: 2 }] }, createDmUpdateLog('run2')).updates);
    expect(sheet().currentHP).toBe(25);
    expect(sheet().dmSync).toEqual({ epoch: 'run2', seq: 1 });
  });
});

describe('a push from before the update can\'t erase it', () => {
  it('puts the DM\'s pending changes back on a sheet that doesn\'t have them', () => {
    const mira = build('Mira');
    const { log } = dmTurn([mira], { damage: [{ name: 'Mira', amount: 12 }] });
    // The player ticked off a spell slot before the hit reached them: their push has full HP.
    const stale = { ...mira, spellSlotsUsed: { ...mira.spellSlotsUsed, 1: 1 } };
    const kept = reapplyPendingDmUpdates(stale, log.all());
    expect(kept.currentHP).toBe(15);
    expect(kept.spellSlotsUsed[1]).toBe(1);
  });

  it('leaves a sheet alone that already has them', () => {
    const mira = build('Mira');
    const { log } = dmTurn([mira], { damage: [{ name: 'Mira', amount: 12 }] });
    const current = { ...mira, currentHP: 15, dmSync: { epoch: 'run1', seq: 1 } };
    expect(reapplyPendingDmUpdates(current, log.all())).toBe(current);
  });

  it('only re-applies that character\'s changes', () => {
    const [mira, bo] = [build('Mira'), build('Bo')];
    const { log } = dmTurn([mira, bo], { damage: [{ name: 'Mira', amount: 12 }, { name: 'Bo', amount: 3 }] });
    expect(reapplyPendingDmUpdates(bo, log.all()).currentHP).toBe(24);
  });
});

describe('the cursor and the wire', () => {
  const u = (epoch: string, seq: number): DmSheetUpdate => ({ epoch, seq, name: 'Mira', changes: [] });

  it('knows which updates a sheet has taken', () => {
    const list = [u('r', 3), u('r', 1), u('r', 2)];
    expect(updatesAfter(list, { epoch: 'r', seq: 1 }).map((x) => x.seq)).toEqual([2, 3]);
    expect(updatesAfter(list, undefined).map((x) => x.seq)).toEqual([1, 2, 3]);
    expect(updatesAfter(list, { epoch: 'old', seq: 9 }).map((x) => x.seq)).toEqual([1, 2, 3]);
  });

  it('drops a malformed update whole rather than half-applying it', () => {
    const parsed = parseDmSheetUpdates([
      { epoch: 'r', seq: 1, name: 'Mira', changes: [{ kind: 'damage', amount: 5 }, { kind: 'explode' }] },
      { epoch: 'r', seq: 2, name: 'Mira', changes: [{ kind: 'heal', amount: 1e9 }, { kind: 'exhaustion', level: 9 }] },
      'nonsense', null,
    ]);
    expect(parsed).toEqual([{ epoch: 'r', seq: 2, name: 'Mira', changes: [{ kind: 'heal', amount: 999 }, { kind: 'exhaustion', level: 6 }] }]);
    expect(parseDmSheetUpdates(undefined)).toEqual([]);
  });

  it('numbers updates in order within one run and keeps a bounded history', () => {
    const log = createDmUpdateLog('r', 3);
    for (let i = 0; i < 5; i++) log.record('Mira', []);
    expect(log.all().map((x) => x.seq)).toEqual([3, 4, 5]);
  });
});
