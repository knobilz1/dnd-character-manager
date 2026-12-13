/**
 * Real monster stat blocks for the live DM, from the 2014 SRD (SRD 5.1).
 *
 * Before this the DM was handed every player's real numbers each turn but no
 * monster's at all: a goblin's AC, HP, attacks and saves came from the model's
 * memory of the Monster Manual, on a low-effort turn, with nothing checking it.
 * That is the shape of "the battles were bad" — numbers that drift, a forgotten
 * resistance, an ogre that hits like a goblin.
 *
 * So when a creature joins the Active Battle Log, its stat block rides on the
 * DM's NEXT turn, once per fight:
 *
 * - **Next turn, not the opening one.** The DM opens the log in the same reply
 *   that starts the fight, so the app only learns who is fighting after that
 *   reply. Round one's first monster swing can still come from memory; every
 *   one after it has the book.
 * - **Once per fight, not every turn.** A turn prompt becomes part of the CLI's
 *   resumed transcript, so a block sent once stays in view — exactly how the
 *   party's sheet digests work. Re-sending it every turn would pile a fresh
 *   copy into the history each time. The sent set is cleared when the fight
 *   ends, so the next fight against the same creature gets it again.
 * - **Matched, then hedged.** The DM can name the creature exactly with the
 *   combatant's `creature` field; otherwise the name is matched ("Goblin 2",
 *   "the bandit captain", "Wolves"). A name that only CONTAINS a creature
 *   ("Ser Aldric, a knight") is offered as a guess the DM may reject, since
 *   a named villain with "knight" in his title need not be a Knight — and a
 *   name that contains one plus a rank ("Goblin Boss") isn't guessed at all,
 *   because the SRD is missing most ranked-up creatures (RANK_WORDS).
 *
 * The data is 2014 on purpose: this table plays 2014, and SRD 5.1 is the free,
 * licensed version of exactly those stat blocks. Loaded lazily — it is ~450 KB
 * of text that only the DM console ever needs, and only once a fight starts.
 */
import type { BattleCombatant, BattleLog } from './dmActions';
import type { SrdMonster } from '../data/srdMonsters.generated';

export type { SrdMonster };

interface IndexedName { tokens: string[]; monster: SrdMonster }

export interface MonsterIndex {
  /** Exact normalized name or alias → monster. */
  exact: Map<string, SrdMonster>;
  /** Every name and alias as tokens, longest first, for "contains" matching. */
  names: IndexedName[];
}

/** "Will-o'-Wisp" and "will o wisp" are the same creature; so are "GOBLIN #2" and "goblin 2". */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Tokens that number or introduce a combatant rather than name it: "Goblin 2", "the ogre", "Orc B". */
function isFiller(token: string): boolean {
  return /^\d+$/.test(token) || token.length === 1 || token === 'the' || token === 'an';
}

function tokensOf(s: string): string[] {
  return normalizeName(s).split(' ').filter((t) => t && !isFiller(t));
}

/** Every singular a table might mean by `word`. Generous on purpose — it is only ever
 *  compared against the SRD's own (singular) names, so "zomby" from "zombies" costs
 *  nothing, while "zombie" matches. */
function singulars(word: string): string[] {
  const out = [word];
  if (word.endsWith('ies')) out.push(`${word.slice(0, -3)}y`);
  if (word.endsWith('ves')) out.push(`${word.slice(0, -3)}f`, `${word.slice(0, -3)}fe`);
  if (word.endsWith('es')) out.push(word.slice(0, -2));
  if (word.endsWith('s') && !word.endsWith('ss')) out.push(word.slice(0, -1));
  if (word.endsWith('men')) out.push(`${word.slice(0, -3)}man`);
  return out;
}

export function buildMonsterIndex(list: readonly SrdMonster[]): MonsterIndex {
  const exact = new Map<string, SrdMonster>();
  const names: IndexedName[] = [];
  for (const monster of list) {
    for (const name of [monster.name, ...(monster.aliases ?? [])]) {
      const key = tokensOf(name).join(' ');
      if (!key) continue;
      // A monster's own name beats another monster's alias for the same words.
      if (!exact.has(key) || name === monster.name) exact.set(key, monster);
      names.push({ tokens: key.split(' '), monster });
    }
  }
  names.sort((a, b) => b.tokens.length - a.tokens.length || b.tokens.join(' ').length - a.tokens.join(' ').length);
  return { exact, names };
}

/** Where `needle` (an SRD name) appears as consecutive words of `hay`, allowing plurals in `hay`; -1 if it doesn't. */
function findName(hay: string[], needle: string[]): number {
  for (let start = 0; start + needle.length <= hay.length; start++) {
    if (needle.every((t, i) => singulars(hay[start + i]).includes(t))) return start;
  }
  return -1;
}

function lookupExact(index: MonsterIndex, text: string): SrdMonster | null {
  const tokens = tokensOf(text);
  if (!tokens.length) return null;
  const direct = index.exact.get(tokens.join(' '));
  if (direct) return direct;
  // "Wolves", "Bandit Captains": the whole name, just plural.
  const last = tokens.length - 1;
  for (const s of singulars(tokens[last]).slice(1)) {
    const hit = index.exact.get([...tokens.slice(0, last), s].join(' '));
    if (hit) return hit;
  }
  return null;
}

/** Words that make a creature a STRONGER version of the one its name contains. The SRD
 *  leaves most of these out — it has Goblin but no Goblin Boss, Hobgoblin but no
 *  Hobgoblin Captain, Orc but no Orc War Chief — and handing a goblin boss the plain
 *  goblin's 7 hit points is worse than handing it nothing, so such a name is reported
 *  unmatched instead of guessed. Not "priest" or "mage": those are SRD creatures of
 *  their own, and a fair guess for a "goblin mage". */
const RANK_WORDS = new Set([
  'boss', 'chief', 'chieftain', 'captain', 'leader', 'king', 'queen', 'lord', 'warlord', 'warchief',
  'champion', 'shaman', 'elder', 'alpha', 'matriarch', 'patriarch', 'commander', 'general',
  'sergeant', 'lieutenant', 'overlord', 'tyrant', 'high',
]);

/** The longest SRD name `text` contains, unless what's left over says it's a ranked-up version. */
function lookupContained(index: MonsterIndex, text: string): SrdMonster | null {
  const tokens = tokensOf(text);
  if (!tokens.length) return null;
  for (const n of index.names) {
    const at = findName(tokens, n.tokens);
    if (at === -1) continue;
    const leftover = [...tokens.slice(0, at), ...tokens.slice(at + n.tokens.length)];
    if (leftover.some((t) => singulars(t).some((s) => RANK_WORDS.has(s)))) continue;
    return n.monster;
  }
  return null;
}

export interface MonsterMatch {
  monster: SrdMonster;
  /** `exact` when the DM named the creature or the combatant's name IS its SRD name;
   *  `guessed` when the name merely contains one. */
  how: 'exact' | 'guessed';
}

/** Which SRD creature a combatant is. `creature` (the DM's own declaration) wins over the
 *  name; within each, an exact name wins over one merely contained in it. */
export function matchSrdMonster(index: MonsterIndex, c: Pick<BattleCombatant, 'name' | 'creature'>): MonsterMatch | null {
  for (const text of [c.creature, c.name]) {
    if (!text?.trim()) continue;
    const exact = lookupExact(index, text);
    if (exact) return { monster: exact, how: 'exact' };
  }
  for (const text of [c.creature, c.name]) {
    if (!text?.trim()) continue;
    const contained = lookupContained(index, text);
    if (contained) return { monster: contained, how: 'guessed' };
  }
  return null;
}

/** The key the sent set uses for a combatant nothing matched — it is reported once too. */
const unmatchedKey = (name: string) => `?${normalizeName(name)}`;

export interface StatBlockBatch {
  /** The prompt section, ready to send. */
  text: string;
  /** Keys to add to the sent set once the engine has actually taken this turn. */
  keys: string[];
}

/** The stat blocks this turn should carry: one per SRD creature in the fight that hasn't
 *  been sent yet, plus a one-time note naming combatants with no SRD block. Party
 *  members, their companions, and anyone on the party's side are skipped — their real
 *  numbers already arrive with the party status. Returns null when there's nothing new. */
export function statBlocksForBattle(
  index: MonsterIndex,
  log: BattleLog | null | undefined,
  alreadySent: ReadonlySet<string>,
  partyNames: readonly string[],
): StatBlockBatch | null {
  if (!log?.combatants?.length) return null;
  const party = new Set(partyNames.flatMap((n) => {
    const norm = normalizeName(n);
    return norm ? [norm, norm.split(' ')[0]] : [];
  }));
  const groups = new Map<string, { match: MonsterMatch; names: string[] }>();
  const unmatched: string[] = [];
  for (const c of log.combatants) {
    if (c.side === 'party' || party.has(normalizeName(c.name))) continue;
    const match = matchSrdMonster(index, c);
    if (!match) {
      if (!alreadySent.has(unmatchedKey(c.name))) unmatched.push(c.name);
      continue;
    }
    if (alreadySent.has(match.monster.name)) continue;
    const group = groups.get(match.monster.name);
    if (group) {
      group.names.push(c.name);
      // One exact claim settles it for the whole group.
      if (match.how === 'exact') group.match = match;
    } else {
      groups.set(match.monster.name, { match, names: [c.name] });
    }
  }
  if (!groups.size && !unmatched.length) return null;

  const sections: string[] = [];
  for (const { match, names } of groups.values()) {
    const who = names.join(', ');
    sections.push(match.how === 'exact'
      ? `[${match.monster.name} — for ${who}]\n${match.monster.block}`
      : `[Guessed from the name — ${match.monster.name}, for ${who}. Use it only if that really is what ${names.length > 1 ? 'they are' : 'this is'}; if not, set \`creature\` on ${names.length > 1 ? 'them' : 'it'} in the battle log to the SRD creature it is, and that block will follow.]\n${match.monster.block}`);
  }
  if (unmatched.length) {
    sections.push(`No 2014 SRD stat block matches: ${unmatched.join(', ')}. If one of them is an ordinary creature under another name, set its \`creature\` in the battle log to the SRD name and its block will follow. Otherwise run it from the adventure's own stat block (recallChapter its appendix if there is one) or your knowledge.`);
  }
  const text = 'Stat blocks for creatures new to this fight — the official 2014 numbers (SRD 5.1). '
    + 'These ARE the creatures: use their AC, hit points, attack bonuses, damage, saving throws, DCs, '
    + 'resistances and immunities exactly, instead of your memory. Track their hp in the battle log as '
    + 'current/max from these blocks (e.g. "5/7"). Each block is sent once per fight — keep it in mind '
    + 'until the fight ends.\n\n'
    + sections.join('\n\n');
  return {
    text,
    keys: [...groups.keys(), ...unmatched.map(unmatchedKey)],
  };
}

let indexPromise: Promise<MonsterIndex> | null = null;

/** The SRD index, loaded on first use (its own ~450 KB chunk) and cached. A failed load
 *  is retried next time rather than cached, so one hiccup can't cost a whole sitting. */
export function loadMonsterIndex(): Promise<MonsterIndex> {
  indexPromise ??= import('../data/srdMonsters.generated')
    .then((m) => buildMonsterIndex(m.SRD_MONSTERS))
    .catch((e) => {
      indexPromise = null;
      throw e;
    });
  return indexPromise;
}
