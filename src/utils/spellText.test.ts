import { describe, it, expect } from 'vitest';
import type { Character } from '../types';
import { ALL_SPELLS, getSpell } from '../data/spells';
import { buildTurnPrompt } from './dmPrompt';
import {
  DISTINCTIVE_SINGLE_WORDS, MAX_SPELLS_PER_TURN, SPELL_TEXT_HEADING,
  findNamedSpells, formatSpell, spellTextForTurn, spellsHeldBy,
} from './spellText';

/**
 * The DM used to rule every spell from its memory of the book. These pin that a
 * spell a player names reaches it as text — and, just as much, that ordinary
 * words ("my shield", "move a hex") don't drag spell text in by accident.
 */

/** Only the fields spellText.ts reads. A full creator-built character would test
 *  the creator; this is about which spells get sent. */
function caster(name: string, spellIds: string[], patch: Partial<Character> = {}): Character {
  return {
    name,
    raceId: 'human',
    classes: [{ classId: 'wizard', level: 5, hitPointsRolled: [] }],
    enabledBooks: ['PHB'],
    spellbook: spellIds.map((spellId) => ({ spellId, isPrepared: true, isAlwaysPrepared: false })),
    ...patch,
  } as unknown as Character;
}

const sent = (party: Character[], spokenText: string, speaker?: string, alreadySent: Set<string> = new Set()) =>
  spellTextForTurn({ party, speaker, spokenText, alreadySent });

const names = (party: Character[], spokenText: string, speaker?: string) =>
  (sent(party, spokenText, speaker)?.keys ?? []).map((k) => getSpell(k.slice('spell:'.length))?.name);

describe('the DM gets a spell\'s text when a player names it', () => {
  const wizard = caster('Ann', ['hold-person', 'fireball', 'shield', 'light', 'hex', 'blindness-deafness', 'tashas-hideous-laughter', 'bigbys-hand']);

  it('sends a named spell with its real numbers and who has it', () => {
    const batch = sent([wizard], 'I want to hold person on the guard captain');
    expect(batch?.keys).toEqual(['spell:hold-person']);
    expect(batch?.text.startsWith(SPELL_TEXT_HEADING)).toBe(true);
    expect(batch?.text).toContain('Hold Person — 2nd-level enchantment');
    expect(batch?.text).toContain('range 60 feet');
    expect(batch?.text).toContain('duration Concentration, up to 1 minute');
    expect(batch?.text).toContain('Wisdom saving throw or be paralyzed');
    expect(batch?.text).toContain('[Ann]');
  });

  it('counts an everyday-word spell only when it is being cast', () => {
    expect(names([wizard], 'I raise my shield and back away')).toEqual([]);
    expect(names([wizard], 'I light the torch')).toEqual([]);
    expect(names([wizard], 'I cast shield!')).toEqual(['Shield']);
    expect(names([wizard], "I'll use my shield spell")).toEqual(['Shield']);
    expect(names([wizard], "I'm casting a 3rd level light")).toEqual(['Light']);
  });

  it('never mistakes hex-mode movement for the Hex spell', () => {
    expect(names([wizard], 'I move two hexes north, to the hex by the door')).toEqual([]);
    expect(names([wizard], 'I cast hex on the ogre')).toEqual(['Hex']);
  });

  it('needs no cue for a name nobody says by accident', () => {
    expect(names([wizard], 'Fireball. Right in the middle of them.')).toEqual(['Fireball']);
  });

  it('knows a spell by its everyday names', () => {
    // Nobody says "Tasha's" every time, and the transcriber may drop it.
    expect(names([wizard], 'I cast hideous laughter on the troll')).toEqual(["Tasha's Hideous Laughter"]);
    expect(names([wizard], "Tasha's hideous laughter on the troll")).toEqual(["Tasha's Hideous Laughter"]);
    // A slashed spell is cast as one half or the other.
    expect(names([wizard], 'I cast blindness on him')).toEqual(['Blindness/Deafness']);
    // ...but "Bigby's Hand" doesn't become "hand", or every handshake would send it.
    expect(names([wizard], 'I shake his hand')).toEqual([]);
    expect(names([wizard], 'I cast fireball from my outstretched hand')).toEqual(['Fireball']);
    expect(names([wizard], "Bigby's hand grabs him")).toEqual(["Bigby's Hand"]);
  });

  it('takes the longest name where two overlap', () => {
    const cleric = caster('Bo', ['cure-wounds', 'mass-cure-wounds']);
    expect(names([cleric], 'mass cure wounds on everyone')).toEqual(['Mass Cure Wounds']);
    expect(names([cleric], 'cure wounds on Ann, then mass cure wounds next round')).toEqual(['Cure Wounds', 'Mass Cure Wounds']);
  });

  it('sends only spells some party member has', () => {
    const cleric = caster('Bo', ['cure-wounds']);
    expect(sent([cleric], 'The cultist hurls a fireball at us')).toBeNull();
  });

  it('when a player speaks, means their own spells; when the DM speaks, anyone\'s', () => {
    const fighter = caster('Cal', []);
    // Cal suggesting Ann's spell isn't Ann casting it.
    expect(sent([wizard, fighter], 'Ann, fireball them!', 'Cal')).toBeNull();
    expect(sent([wizard, fighter], 'I fireball them', 'ann')?.keys).toEqual(['spell:fireball']);
    expect(sent([wizard, fighter], 'Ann casts fireball')?.text).toContain('[Ann]');
  });

  it('names every holder of a shared spell', () => {
    const other = caster('Dee', ['fireball']);
    expect(sent([wizard, other], 'fireball')?.text).toContain('[Ann, Dee]');
  });

  it('sends each spell once per conversation', () => {
    expect(sent([wizard], 'fireball again', undefined, new Set(['spell:fireball']))).toBeNull();
    const batch = sent([wizard], 'fireball, then hold person', undefined, new Set(['spell:fireball']));
    expect(batch?.keys).toEqual(['spell:hold-person']);
    expect(batch?.text).not.toContain('Fireball —');
  });

  it('caps the spells in one turn', () => {
    const line = 'I cast shield, light, hex, fireball, hold person and blindness';
    expect(sent([wizard], line)?.keys.length).toBe(MAX_SPELLS_PER_TURN);
  });
});

describe('which spells a character holds', () => {
  it('includes species spells only from the level they arrive', () => {
    const young = caster('Ira', [], { raceId: 'tiefling', classes: [{ classId: 'fighter', level: 1, hitPointsRolled: [] }] } as Partial<Character>);
    const ids = (c: Character) => spellsHeldBy(c).map((s) => s.id);
    expect(ids(young)).toContain('thaumaturgy');
    expect(ids(young)).not.toContain('darkness');
    const older = caster('Ira', [], { raceId: 'tiefling', classes: [{ classId: 'fighter', level: 5, hitPointsRolled: [] }] } as Partial<Character>);
    expect(ids(older)).toContain('darkness');
  });

  it('includes spells a feat gave them', () => {
    const c = caster('Jo', [], { selectedFeatSpells: { 'magic-initiate:cantrips': ['fire-bolt'] } } as Partial<Character>);
    expect(spellsHeldBy(c).map((s) => s.id)).toContain('fire-bolt');
  });

  it('gives a 2024 character nothing the 2024 book may have rewritten', () => {
    // The spell data is the 2014 text apart from the 2024 book's new spells, and the
    // 2024 Cure Wounds heals 2d8 where this text says 1d8.
    const c = caster('Kit', ['cure-wounds', 'starry-wisp'], { enabledBooks: ['PHB2024'] } as Partial<Character>);
    expect(spellsHeldBy(c).map((s) => s.id)).toEqual(['starry-wisp']);
    expect(sent([c], 'I cast cure wounds on Ann')).toBeNull();
  });
});

describe('the text the DM reads', () => {
  it('reads like the book: level and school, cantrips, rituals, upcasting', () => {
    const fireball = formatSpell(getSpell('fireball')!, []);
    expect(fireball).toMatch(/^Fireball — 3rd-level evocation · casting time 1 action · range 150 feet/);
    expect(fireball).toContain('At higher levels:');
    expect(formatSpell(getSpell('light')!, [])).toMatch(/^Light — Evocation cantrip/);
    expect(formatSpell(getSpell('detect-magic')!, [])).toMatch(/^Detect Magic — 1st-level divination \(ritual\)/);
  });

  it('sits right before what was said, after the battle log and stat blocks', () => {
    const prompt = buildTurnPrompt({
      party: [], spokenText: 'I cast hold person', battleMode: 'grid', speaker: 'Ann',
      statBlocks: 'STAT BLOCKS', spellText: 'SPELL TEXT',
    });
    const parts = prompt.split('\n\n');
    expect(parts.at(-1)).toBe('The player playing Ann says: I cast hold person');
    expect(parts.at(-2)).toBe('SPELL TEXT');
    expect(parts.at(-3)).toBe('STAT BLOCKS');
  });
});

describe('the list of names that count without "cast"', () => {
  it('holds only real single-word spell names', () => {
    // A typo here would silently cue-gate the spell it meant, so pin it to the data.
    const singles = new Set(ALL_SPELLS.map((s) => s.name.toLowerCase()).filter((n) => /^[a-z]+$/.test(n)));
    for (const w of DISTINCTIVE_SINGLE_WORDS) expect(singles, w).toContain(w);
  });

  it('matches nothing in plain table talk', () => {
    // Everything on every sheet, against ordinary lines: none of them casts anything.
    const everything = ALL_SPELLS.filter((s) => s.sourceBook !== 'PHB2024');
    const lines = [
      'I raise my shield and step back',
      'Can I light a torch and look around?',
      'I move two hexes toward the door',
      'Let\'s rest here, I need some sleep',
      'I command the guard to drop his weapon',
      'I want to bless this meal before we eat',
      'Is there a gate in the wall?',
      'I wish we had brought more rope',
      'I knock on the door',
      'Can I jump across the gap?',
      'I send a message to the guild',
      'I want to identify the ring',
      'The silence is unsettling',
      'I put my sword away and hold out my hand',
    ];
    for (const line of lines) expect(findNamedSpells(line, everything).map((s) => s.name), line).toEqual([]);
  });
});
