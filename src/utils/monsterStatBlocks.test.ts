import { describe, it, expect } from 'vitest';
import { SRD_MONSTERS } from '../data/srdMonsters.generated';
import { buildMonsterIndex, matchSrdMonster, statBlocksForBattle } from './monsterStatBlocks';
import { buildTurnPrompt } from './dmPrompt';
import { parseDmReply, applyBattleLog, type BattleLog } from './dmActions';

const index = buildMonsterIndex(SRD_MONSTERS);
const block = (name: string) => {
  const m = SRD_MONSTERS.find((x) => x.name === name);
  if (!m) throw new Error(`no SRD monster named ${name}`);
  return m.block;
};
const matched = (name: string, creature?: string) => {
  const m = matchSrdMonster(index, { name, creature });
  return m ? `${m.monster.name} (${m.how})` : null;
};
const log = (...combatants: BattleLog['combatants']): BattleLog => ({ combatants });

// Every number below is copied from the printed 2014 Monster Manual / SRD 5.1, NOT from the
// generator or its source data — a test that reads the same JSON the generator read would
// pass on a renderer that dropped every recharge and swapped every save.
describe('SRD 5.1 stat blocks match the book', () => {
  it('has the whole SRD and no name twice', () => {
    expect(SRD_MONSTERS.length).toBe(334);
    expect(new Set(SRD_MONSTERS.map((m) => m.name)).size).toBe(SRD_MONSTERS.length);
  });

  it('goblin', () => {
    const b = block('Goblin');
    expect(b).toContain('AC 15 (leather armor, shield)');
    expect(b).toContain('HP 7 (2d6)');
    expect(b).toContain('Scimitar. Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 5 (1d6 + 2) slashing damage.');
    expect(b).toContain('Nimble Escape');
    expect(b).toContain('CR 1/4');
  });

  it('adult red dragon: recharge, legendary actions, and every save including the unproficient ones', () => {
    const b = block('Adult Red Dragon');
    expect(b).toContain('AC 19 (natural armor)');
    expect(b).toContain('HP 256 (19d12+133)');
    expect(b).toContain('Fire Breath (Recharge 5-6)');
    expect(b).toContain('DC 21 Dexterity saving throw');
    expect(b).toContain('Legendary Resistance (3/Day)');
    expect(b).toContain('Legendary actions (3 per round');
    // Book: Dex +6, Con +13, Wis +7, Cha +11 proficient; Str 27 and Int 16 are bare modifiers.
    expect(b).toContain('Saving throws: Str +8, Dex +6, Con +13, Int +3, Wis +7, Cha +11.');
    expect(b).toContain('Damage immunities: fire.');
  });

  it('ogre', () => {
    const b = block('Ogre');
    expect(b).toContain('AC 11 (hide armor)');
    expect(b).toContain('HP 59 (7d10+21)');
    expect(b).toContain('Greatclub. Melee Weapon Attack: +6 to hit, reach 5 ft., one target. Hit: 13 (2d8 + 4) bludgeoning damage.');
  });

  it('skeleton keeps its vulnerability and immunities', () => {
    const b = block('Skeleton');
    expect(b).toContain('Damage vulnerabilities: bludgeoning.');
    expect(b).toContain('Damage immunities: poison.');
    expect(b).toContain('AC 13 (armor scraps)');
    expect(b).toMatch(/Condition immunities: [^\n]*exhaustion/);
    expect(b).toMatch(/Condition immunities: [^\n]*poisoned/);
  });

  it('a short-rest recharge and a spell list on one line', () => {
    expect(block('Chimera')).toContain('Fire Breath (Recharge 5-6)');
    const lich = block('Lich');
    expect(lich).toMatch(/Cantrips \(at will\): [^;\n]+; 1st level \(4 slots\)/);
  });

  it('renders cleanly — no doubled full stops, no holes', () => {
    for (const m of SRD_MONSTERS) {
      expect(m.block, m.name).not.toMatch(/ft\.\.|undefined|NaN|\[object/);
    }
  });
});

describe('matching a combatant to its stat block', () => {
  it('reads the names a DM actually writes', () => {
    expect(matched('Goblin 2')).toBe('Goblin (exact)');
    expect(matched('the bandit captain')).toBe('Bandit Captain (exact)');
    expect(matched("Will-o'-wisp")).toBe("Will-o'-Wisp (exact)");
    expect(matched('Swarm of Bats')).toBe('Swarm of Bats (exact)');
  });

  it('takes plurals', () => {
    expect(matched('Wolves')).toBe('Wolf (exact)');
    expect(matched('Giant Spiders')).toBe('Giant Spider (exact)');
    expect(matched('Harpies')).toBe('Harpy (exact)');
    expect(matched('Zombies')).toBe('Zombie (exact)');
  });

  it('prefers the longest creature a name contains, and calls it a guess', () => {
    expect(matched('Bandit Captain Vex')).toBe('Bandit Captain (guessed)');
    expect(matched('Goblin Archer')).toBe('Goblin (guessed)');
  });

  it("won't hand a ranked-up creature the SRD's weaker one", () => {
    // None of these is in SRD 5.1, and each one's name contains a creature that is.
    expect(matched('Grik the goblin boss')).toBeNull();
    expect(matched('Hobgoblin Captain')).toBeNull();
    expect(matched('Orc War Chief')).toBeNull();
    expect(matched('Gnoll Pack Lord')).toBeNull();
  });

  it('lets the DM name the creature outright', () => {
    expect(matched('Grukk', 'Bugbear')).toBe('Bugbear (exact)');
    // The declaration beats what the name merely contains.
    expect(matched('Wolf-Rider Sela', 'Scout')).toBe('Scout (exact)');
  });

  it('gives a shapechanger its usual fighting form', () => {
    expect(matched('Vampire')).toBe('Vampire, Vampire Form (exact)');
    expect(matched('Werewolf')).toBe('Werewolf, Hybrid Form (exact)');
    expect(matched('Werewolf', 'werewolf in wolf form')).toBe('Werewolf, Wolf Form (exact)');
  });

  it('matches nothing for a creature the SRD does not have', () => {
    expect(matched('Strahd von Zarovich')).toBeNull();
  });
});

describe('statBlocksForBattle: what the next turn carries', () => {
  it('sends one block per creature, naming every combatant it covers', () => {
    const batch = statBlocksForBattle(index, log({ name: 'Goblin 1', side: 'enemy' }, { name: 'Goblin 2', side: 'enemy' }), new Set(), []);
    expect(batch?.keys).toEqual(['Goblin']);
    expect(batch?.text).toContain('[Goblin — for Goblin 1, Goblin 2]');
    expect(batch?.text.match(/HP 7 \(2d6\)/g)).toHaveLength(1);
  });

  it('skips the party, their companions, and anyone already sent', () => {
    const fight = log(
      { name: 'Thorin', side: 'party' },
      { name: 'Mira' },                   // a PC the DM forgot to give a side
      { name: 'Biscuit', side: 'ally' },  // Mira's wolf
      { name: 'Wolf 1', side: 'enemy' },
      { name: 'Ogre', side: 'enemy' },
    );
    const batch = statBlocksForBattle(index, fight, new Set(['Ogre']), ['Thorin Oakenshield', 'Mira', 'Biscuit']);
    expect(batch?.keys).toEqual(['Wolf']);
    expect(batch?.text).not.toContain('Thorin');
    expect(batch?.text).not.toContain('Biscuit');
  });

  it('returns nothing once everything in the fight has been sent', () => {
    expect(statBlocksForBattle(index, log({ name: 'Goblin 1' }), new Set(['Goblin']), [])).toBeNull();
    expect(statBlocksForBattle(index, log(), new Set(), [])).toBeNull();
    expect(statBlocksForBattle(index, null, new Set(), [])).toBeNull();
  });

  it('hedges a guess and reports an unmatched name once', () => {
    const batch = statBlocksForBattle(index, log({ name: 'Bandit Captain Vex' }, { name: 'Strahd' }, { name: 'Goblin Boss' }), new Set(), []);
    expect(batch?.text).toContain('[Guessed from the name — Bandit Captain, for Bandit Captain Vex.');
    expect(batch?.text).toContain('No 2014 SRD stat block matches: Strahd, Goblin Boss.');
    expect(batch?.text).not.toContain('[Goblin');
    expect(batch?.keys).toEqual(['Bandit Captain', '?strahd', '?goblin boss']);
    expect(statBlocksForBattle(index, log({ name: 'Strahd' }), new Set(batch?.keys), [])).toBeNull();
  });

  it('one exact claim settles a group the names only guessed at', () => {
    const batch = statBlocksForBattle(index, log({ name: 'Bandit Captain Vex' }, { name: 'Bandit Captain' }), new Set(), []);
    expect(batch?.text).toContain('[Bandit Captain — for Bandit Captain Vex, Bandit Captain]');
    expect(batch?.text).not.toContain('Guessed');
  });
});

describe("the DM's `creature` declaration survives the reply", () => {
  it('is parsed out of the dm-actions block and kept in the running log', () => {
    const reply = 'Grukk lumbers out of the dark.\n```dm-actions\n{"battleLog": {"combatants": [{"name": "Grukk", "side": "enemy", "creature": "Bugbear"}]}}\n```';
    const { actions, warnings } = parseDmReply(reply);
    expect(warnings).toEqual([]);
    const next = applyBattleLog(null, actions?.battleLog);
    expect(next.combatants[0].creature).toBe('Bugbear');
    expect(statBlocksForBattle(index, next, new Set(), [])?.text).toContain('[Bugbear — for Grukk]');
  });
});

describe('the turn prompt carries the blocks after the battle log', () => {
  it('places them between the log and what was said', () => {
    const battleLog = log({ name: 'Goblin 1', side: 'enemy', hp: '7/7', creature: 'Goblin' });
    const statBlocks = statBlocksForBattle(index, battleLog, new Set(), [])?.text;
    const prompt = buildTurnPrompt({ party: [], spokenText: 'I swing at the goblin.', battleMode: 'theater', battleLog, statBlocks });
    const logAt = prompt.indexOf('Active battle log');
    const blockAt = prompt.indexOf('Stat blocks for creatures new to this fight');
    const saidAt = prompt.indexOf('I swing at the goblin.');
    expect(logAt).toBeGreaterThan(-1);
    expect(blockAt).toBeGreaterThan(logAt);
    expect(saidAt).toBeGreaterThan(blockAt);
    expect(prompt).toContain('- Goblin 1 — enemy | Goblin | HP 7/7');
  });
});
