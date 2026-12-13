import type { Character, Condition, ConditionLabel, ExhaustionLevel } from '../types';

/**
 * conditionNames.ts — turns the words a DM (or a player) uses for a condition into what
 * a sheet tracks, for BOTH copies of a character: the DM console's (applyDmActions) and
 * the player's own sheet (applyDmSheetUpdates). One function on both sides is the point —
 * the player's next push replaces the DM's copy, so anything the two read differently
 * is silently lost from the DM's view a few seconds later.
 *
 * Reported: "all conditions should be tracked". The sheet only knew the 14 by their exact
 * names, so the DM's "Blessed", "Hunter's Mark" or "frightened of the ogre" was dropped
 * from the sheet — and then from the DM's copy too, the moment the player's sheet synced.
 * Now:
 *  - the 14 are recognised by their leading word, so a qualifier ("grappled by the
 *    ogre", "knocked prone") still lands on the real condition and its mechanics;
 *  - anything else is kept in the DM's own words, as a tracked effect with no mechanics;
 *  - exhaustion goes to the exhaustion level, never into the list (the sheet tracks it
 *    there, and load() strips 'Exhaustion' out of the list).
 */

/** The 14 conditions, without Exhaustion (a level, not an entry). */
export const OFFICIAL_CONDITIONS: Condition[] = [
  'Blinded', 'Charmed', 'Deafened', 'Frightened', 'Grappled', 'Incapacitated', 'Invisible',
  'Paralyzed', 'Petrified', 'Poisoned', 'Prone', 'Restrained', 'Stunned', 'Unconscious',
];

const OFFICIAL_WORDS: Record<string, Condition> = {
  ...Object.fromEntries(OFFICIAL_CONDITIONS.map((c) => [c.toLowerCase(), c])),
  blind: 'Blinded', deaf: 'Deafened', paralysed: 'Paralyzed',
};

/** Words a DM puts in front of a condition without changing which one it is. */
const LEAD_WORDS = new Set(['now', 'is', 'becomes', 'became', 'falls', 'fell', 'knocked']);

/** Longest label kept: a DM's whole sentence shouldn't become a sheet entry. */
const MAX_LABEL = 60;

export function isOfficialCondition(label: string): label is Condition {
  return (OFFICIAL_CONDITIONS as string[]).includes(label);
}

/** The official condition a phrase names by its leading word, or null. Leading only:
 *  "immune to frightened" (Heroism) must NOT become Frightened. */
function officialIn(phrase: string): Condition | null {
  const words = phrase.trim().toLowerCase().split(/[^a-z']+/).filter(Boolean);
  let i = 0;
  while (i < words.length - 1 && LEAD_WORDS.has(words[i])) i++;
  if (words[i - 1] === 'knocked' || words[i] === 'knocked') {
    if (words[i] === 'out' || words[i] === 'unconscious') return 'Unconscious';
    if (words[i] === 'down' || words[i] === 'prone') return 'Prone';
  }
  return OFFICIAL_WORDS[words[i]] ?? null;
}

export type ReadCondition =
  | { kind: 'labels'; labels: ConditionLabel[] }
  | { kind: 'exhaustion'; set?: number; by: number }
  | null;

const EXHAUSTION = /^(?:(a|one|\d+)\s+levels?\s+of\s+)?exhaust(?:ed|ion)\b(.*)$/i;

/** What a condition phrase means on a sheet. null for an empty phrase. */
export function readCondition(text: string): ReadCondition {
  const phrase = text.replace(/\s+/g, ' ').trim();
  if (!phrase) return null;

  const ex = EXHAUSTION.exec(phrase);
  if (ex) {
    // "exhaustion (level 2)" and "exhaustion 2" name the level it is now.
    const levelTo = /\blevel\s*(\d)/i.exec(ex[2] ?? '') ?? /^\s*\(?\s*(\d)\s*\)?\s*$/.exec(ex[2] ?? '');
    if (levelTo) return { kind: 'exhaustion', set: Number(levelTo[1]), by: 0 };
    const by = ex[1] && /^\d+$/.test(ex[1]) ? Number(ex[1]) : 1;
    return { kind: 'exhaustion', by };
  }

  // "Poisoned and prone" is two conditions — but only when every part is one, or
  // "blinded by smoke and ash" would split into nonsense.
  const parts = phrase.split(/\s*(?:,|&|\band\b)\s*/i).filter(Boolean);
  if (parts.length > 1 && parts.every((p) => officialIn(p))) {
    return { kind: 'labels', labels: [...new Set(parts.map((p) => officialIn(p)!))] };
  }
  const official = officialIn(phrase);
  if (official) return { kind: 'labels', labels: [official] };

  const label = phrase.length > MAX_LABEL ? `${phrase.slice(0, MAX_LABEL - 1).trimEnd()}…` : phrase;
  return { kind: 'labels', labels: [label.charAt(0).toUpperCase() + label.slice(1)] };
}

const SUFFIXES = ['ed', 'd', 's', 'es', 'ing'];
const sameWord = (a: string, b: string) =>
  a === b || SUFFIXES.some((s) => a === b + s || b === a + s);
const words = (label: string) => label.toLowerCase()
  .replace(/\([^)]*\)/g, ' ')
  .replace(/['’]/g, '')
  .split(/[^a-z0-9]+/)
  .filter(Boolean);

/**
 * Whether two labels name the same thing, so adding one twice doesn't list it twice and
 * removing "Hunter's Mark" takes off "Hunter's Mark (from Kael)". Official conditions
 * compare by name. Other effects compare word by word, allowing an inflection ("Bless"
 * and "Blessed", "Haste" and "Hasted") and a shorter one that is the longer's opening
 * words — but not a shared prefix inside a word ("Hex" is not "Hexblade's Curse").
 */
export function sameCondition(a: string, b: string): boolean {
  const oa = isOfficialCondition(a) ? a : officialIn(a);
  const ob = isOfficialCondition(b) ? b : officialIn(b);
  if (oa || ob) return oa === ob;
  const wa = words(a), wb = words(b);
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.length > 0 && short.every((w, i) => sameWord(w, long[i]));
}

const clampExhaustion = (n: number) => Math.max(0, Math.min(6, n)) as ExhaustionLevel;

/**
 * Applies one condition phrase to a character. Pure, and the only place either copy
 * changes a condition from a phrase. `said` is the plain description for the player's
 * note ("now Blessed", "exhaustion 2"), or null when the phrase was empty.
 */
export function applyConditionText(c: Character, text: string, add: boolean): { character: Character; said: string | null } {
  const read = readCondition(text);
  if (!read) return { character: c, said: null };

  if (read.kind === 'exhaustion') {
    const now = c.exhaustionLevel ?? 0;
    // Removing steps down: a long rest's "removeCondition exhaustion" is one level
    // (PHB p.291), and a level named in a removal is where it was, not where it goes.
    const level = clampExhaustion(add
      ? (read.set ?? now + read.by)
      : now - (read.set !== undefined ? 1 : read.by));
    return { character: level === now ? c : { ...c, exhaustionLevel: level }, said: `exhaustion ${level}` };
  }

  if (add) {
    const fresh = read.labels.filter((l) => !c.conditions.some((x) => sameCondition(x, l)));
    return {
      character: fresh.length ? { ...c, conditions: [...c.conditions, ...fresh] } : c,
      said: `now ${read.labels.join(' and ')}`,
    };
  }
  const gone = c.conditions.filter((x) => read.labels.some((l) => sameCondition(x, l)));
  return {
    character: gone.length ? { ...c, conditions: c.conditions.filter((x) => !gone.includes(x)) } : c,
    said: `no longer ${(gone.length ? gone : read.labels).join(' and ')}`,
  };
}
