import type { Character, Spell } from '../types';
import { getSpell } from '../data/spells';
import { getRace } from '../data/races';

/**
 * spellText.ts — the exact rules text of a spell, handed to the live DM on the
 * turn a player names it.
 *
 * The DM gets the party's spell NAMES at roll call (sheetDigest.ts) and nothing
 * else: what Hold Person's save is, what Fireball does at 5th level, whether
 * Spiritual Weapon needs concentration all came from the model's memory of the
 * Player's Handbook, and nothing checked it. The app already carries the full
 * text of every spell on every sheet — the sheet and dice roller read it — so
 * this hands the same text to the DM, once per conversation, when it's needed.
 *
 * Matching is deliberately narrow:
 *   - Only spells some party member actually has. A goblin shaman's Sleep is the
 *     DM's own business; a player's is what the table will argue about.
 *   - Many spell names are ordinary words — Shield, Light, Sleep, Command, and
 *     Hex, which in hex battle mode is said every turn. Those count only next to
 *     "cast"/"spell"/"cantrip". Names nobody says by accident (Fireball,
 *     Counterspell) count anywhere, as do multi-word names.
 *   - A miss costs nothing new: the DM rules from memory, as it always has. A
 *     false hit costs a few hundred characters once. So when unsure, the list
 *     below leaves a word cue-gated.
 */

/** Single-word spell names that are never said by accident, so they need no
 *  "cast" beside them. Anything NOT listed here needs one. Keep it to words that
 *  only mean the spell — when in doubt, leave it out (see the module doc). */
export const DISTINCTIVE_SINGLE_WORDS: ReadonlySet<string> = new Set([
  'barkskin', 'banishment', 'catnap', 'clairvoyance', 'cloudkill', 'counterspell', 'darkvision',
  'demiplane', 'disintegrate', 'druidcraft', 'earthbind', 'elementalism', 'enervation', 'entangle',
  'etherealness', 'eyebite', 'feeblemind', 'fireball', 'forbiddance', 'forcecage', 'frostbite',
  'geas', 'glibness', 'goodberry', 'longstrider', 'moonbeam', 'nondetection', 'passwall',
  'polymorph', 'prestidigitation', 'pyrotechnics', 'revivify', 'shapechange', 'shillelagh',
  'simulacrum', 'skywrite', 'stoneskin', 'thaumaturgy', 'thunderclap', 'thunderwave', 'wristpocket',
]);

/** Words that say a spell is being cast. A cue-gated name counts when one of the
 *  CUES_BEFORE comes up to CUE_WINDOW words ahead of it ("I'm casting a 3rd level
 *  sleep" is four), or one of CUES_AFTER is the next word or the one after ("my
 *  shield spell", "the light cantrip"). */
const CUES_BEFORE = new Set(['cast', 'casts', 'casting', 'recast', 'upcast', 'upcasting', 'spell', 'cantrip']);
const CUES_AFTER = new Set(['spell', 'spells', 'cantrip']);
const CUE_WINDOW = 5;

/** At most this many spells' text per turn. A turn naming more is unusual, and an
 *  unbounded list would let one rambling line push thousands of characters in. The
 *  rest are not lost: they go out the next time they're named. */
export const MAX_SPELLS_PER_TURN = 4;

/** Lowercased words, apostrophes dropped ("Tasha's" → "tashas") so the speech
 *  and the spell name agree however the transcriber spelled the possessive. */
export function speechTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Every way a spell's name can be said, as token lists. Besides the name itself:
 *  - the possessive wizard dropped ("Tasha's Hideous Laughter" → "hideous
 *    laughter"), since nobody at a table says "Melf's" every time — but only when
 *    what's left is two words or more; "Bigby's Hand" → "hand" would fire on
 *    every handshake;
 *  - each half of a slashed name ("Blindness/Deafness"), since a player casts one
 *    or the other. */
export function spellAliases(name: string): string[][] {
  const out: string[][] = [speechTokens(name)];
  const firstWord = name.split(/\s+/)[0] ?? '';
  if (/['’]s?$/.test(firstWord)) {
    const rest = speechTokens(name.slice(firstWord.length));
    if (rest.length >= 2) out.push(rest);
  }
  if (name.includes('/')) {
    for (const half of name.split('/')) {
      const t = speechTokens(half);
      if (t.length) out.push(t);
    }
  }
  return out.filter((a) => a.length > 0);
}

function needsCue(alias: string[]): boolean {
  return alias.length === 1 && !DISTINCTIVE_SINGLE_WORDS.has(alias[0]);
}

function hasCue(tokens: string[], start: number, end: number): boolean {
  for (let i = Math.max(0, start - CUE_WINDOW); i < start; i++) {
    if (CUES_BEFORE.has(tokens[i])) return true;
  }
  for (let i = end; i < Math.min(tokens.length, end + 2); i++) {
    if (CUES_AFTER.has(tokens[i])) return true;
  }
  return false;
}

/** The spells from `candidates` that `text` names, in the order they're said.
 *  Longest match wins where two overlap, so "mass cure wounds" is Mass Cure
 *  Wounds and not Cure Wounds as well. */
export function findNamedSpells(text: string, candidates: Spell[]): Spell[] {
  const tokens = speechTokens(text);
  const hits: { start: number; end: number; spell: Spell }[] = [];
  for (const spell of candidates) {
    for (const alias of spellAliases(spell.name)) {
      for (let i = 0; i + alias.length <= tokens.length; i++) {
        if (!alias.every((w, k) => tokens[i + k] === w)) continue;
        if (needsCue(alias) && !hasCue(tokens, i, i + alias.length)) continue;
        hits.push({ start: i, end: i + alias.length, spell });
      }
    }
  }
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const claimed = new Array<boolean>(tokens.length).fill(false);
  const kept: typeof hits = [];
  for (const h of hits) {
    let free = true;
    for (let i = h.start; i < h.end; i++) if (claimed[i]) { free = false; break; }
    if (!free) continue;
    for (let i = h.start; i < h.end; i++) claimed[i] = true;
    kept.push(h);
  }
  kept.sort((a, b) => a.start - b.start);
  const seen = new Set<string>();
  return kept.map((h) => h.spell).filter((s) => !seen.has(s.id) && !!seen.add(s.id));
}

/** Every spell this character can cast whose text the app holds correctly for
 *  their edition: their spellbook, their feats' spells, their species' innate
 *  spells.
 *
 *  A 2024 character is limited to the spells printed new in the 2024 book. The
 *  spell data is otherwise the 2014 text, and the 2024 book changed many of the
 *  spells it reprinted (Cure Wounds heals 2d8, Spiritual Weapon needs
 *  concentration) — handing those to the DM labelled "exact rules" would be worse
 *  than sending nothing and letting it use its own knowledge of the 2024 book. */
export function spellsHeldBy(c: Character): Spell[] {
  const ids = new Set<string>();
  for (const s of c.spellbook ?? []) ids.add(s.spellId);
  for (const list of Object.values(c.selectedFeatSpells ?? {})) for (const id of list) ids.add(id);
  // A species spell arrives at a character level (a tiefling's Darkness at 5th) — before
  // that it isn't theirs, and naming it shouldn't send it.
  const level = (c.classes ?? []).reduce((n, k) => n + (k.level ?? 0), 0);
  for (const s of getRace(c.raceId)?.innateSpells ?? []) {
    if (level >= (s.minCharLevel ?? 1)) ids.add(s.spellId);
  }
  const plays2024 = (c.enabledBooks ?? []).includes('PHB2024');
  const out: Spell[] = [];
  for (const id of ids) {
    const spell = getSpell(id);
    if (!spell) continue;
    if (plays2024 && spell.sourceBook !== 'PHB2024') continue;
    out.push(spell);
  }
  return out;
}

const ORDINALS = ['cantrip', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];

/** One spell as the DM reads it: the header a stat line would give, then the
 *  text, then what changes with a higher slot. */
export function formatSpell(spell: Spell, holders: string[]): string {
  const kind = spell.level === 0
    ? `${spell.school} cantrip`
    : `${ORDINALS[spell.level]}-level ${spell.school.toLowerCase()}`;
  const components = spell.components.join(', ')
    + (spell.materialComponent ? ` (${spell.materialComponent})` : '');
  const header = [
    `${spell.name} — ${kind}${spell.ritual ? ' (ritual)' : ''}`,
    `casting time ${spell.castingTime}`,
    `range ${spell.range}`,
    `components ${components}`,
    `duration ${spell.duration}`,
  ].join(' · ');
  const who = holders.length ? ` [${holders.join(', ')}]` : '';
  const lines = [header + who, spell.description.trim()];
  if (spell.atHigherLevels) lines.push(`At higher levels: ${spell.atHigherLevels.trim()}`);
  return lines.join('\n');
}

export const SPELL_TEXT_HEADING =
  "Spell rules — the full text of the spells just named that are on the party's sheets "
  + '(in [brackets]: who has it). Each is sent once a session, so keep it in mind after this turn. '
  + 'Rule these spells from this text, not from memory: range, save, damage, duration and '
  + 'concentration are exactly as written here. Naming a spell is not casting it — go by what '
  + 'the player actually does.';

export interface SpellTextBatch {
  text: string;
  /** Marked sent once the engine has taken the turn — the same pattern as the
   *  monster stat blocks in DMConsolePage. */
  keys: string[];
}

/** The spell text this turn should carry, or null if it names no spell the DM
 *  hasn't already been given in this conversation.
 *
 *  When a player speaks for their own character (`speaker`), only that
 *  character's spells are considered — Fireball from the 2014 wizard is what the
 *  2014 wizard means. When the DM speaks at the table, everyone's are. */
export function spellTextForTurn(opts: {
  party: Character[];
  speaker?: string;
  spokenText: string;
  alreadySent: ReadonlySet<string>;
}): SpellTextBatch | null {
  const { party, speaker, spokenText, alreadySent } = opts;
  const own = speaker
    ? party.filter((c) => c.name.trim().toLowerCase() === speaker.trim().toLowerCase())
    : [];
  const casters = own.length ? own : party;

  const holders = new Map<string, string[]>();
  const candidates = new Map<string, Spell>();
  for (const c of casters) {
    for (const spell of spellsHeldBy(c)) {
      candidates.set(spell.id, spell);
      const names = holders.get(spell.id) ?? [];
      if (!names.includes(c.name)) names.push(c.name);
      holders.set(spell.id, names);
    }
  }
  if (!candidates.size) return null;

  const named = findNamedSpells(spokenText, [...candidates.values()])
    .filter((s) => !alreadySent.has(`spell:${s.id}`))
    .slice(0, MAX_SPELLS_PER_TURN);
  if (!named.length) return null;

  return {
    text: [SPELL_TEXT_HEADING, ...named.map((s) => formatSpell(s, holders.get(s.id) ?? []))].join('\n\n'),
    keys: named.map((s) => `spell:${s.id}`),
  };
}
