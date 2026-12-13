#!/usr/bin/env node
/**
 * Builds src/data/srdMonsters.generated.ts — every 2014 SRD 5.1 monster as a
 * compact plain-text stat block the live DM is handed when that creature joins
 * a fight (see src/utils/monsterStatBlocks.ts for when and why).
 *
 * Source: the 5e-bits/5e-database project's `src/2014/en/5e-SRD-Monsters.json`
 * (MIT), which is the SRD 5.1 monster appendix as structured data. The SRD 5.1
 * text itself is Wizards of the Coast's, released under CC-BY-4.0 — the
 * attribution below is a condition of that licence, not decoration, so it is
 * written into the generated file's header and must stay there.
 *
 *   git clone --depth 1 --filter=blob:none --sparse https://github.com/5e-bits/5e-database db
 *   (cd db && git sparse-checkout set src/2014)
 *   node scripts/build-srd-monsters.mjs db/src/2014/en/5e-SRD-Monsters.json
 *
 * Rendered offline rather than at runtime because the app only ever needs the
 * text, and a pre-rendered block is what a test can check against the book.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/build-srd-monsters.mjs <path to 5e-SRD-Monsters.json>');
  process.exit(1);
}
const monsters = JSON.parse(readFileSync(src, 'utf8'));
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'srdMonsters.generated.ts');

const ABILITIES = [
  ['strength', 'STR', 'Str'],
  ['dexterity', 'DEX', 'Dex'],
  ['constitution', 'CON', 'Con'],
  ['intelligence', 'INT', 'Int'],
  ['wisdom', 'WIS', 'Wis'],
  ['charisma', 'CHA', 'Cha'],
];

const signed = (n) => (n >= 0 ? `+${n}` : `${n}`);
/** Ends a line with one full stop — the source's speeds end in "ft." already. */
const stop = (s) => (s.endsWith('.') ? s : `${s}.`);
/** One line per entry: a spellcaster's bulleted spell list becomes "; "-separated. */
const oneLine = (s) => s.replace(/:\s*\n+\s*-\s*/g, ': ').replace(/\s*\n+\s*-\s*/g, '; ').replace(/\s*\n+\s*/g, ' ')
  .replace(/ft\.\./g, 'ft.'); // the source's own "10 ft.." typos (Azer, Lion, …)
const mod = (score) => Math.floor((score - 10) / 2);

function crText(cr) {
  if (cr === 0.125) return '1/8';
  if (cr === 0.25) return '1/4';
  if (cr === 0.5) return '1/2';
  return String(cr);
}

function armorClass(list) {
  return list
    .map((ac) => {
      const why =
        ac.type === 'armor' ? (ac.armor ?? []).map((a) => a.name.toLowerCase()).join(', ') || (ac.desc ?? '')
        : ac.type === 'natural' ? 'natural armor'
        : ac.type === 'spell' ? `with ${ac.spell.name.toLowerCase()}`
        : ac.type === 'condition' ? `while ${ac.condition.name.toLowerCase()}`
        : '';
      return why ? `${ac.value} (${why})` : String(ac.value);
    })
    .join(', or ');
}

function speed(s) {
  const parts = [];
  if (s.walk) parts.push(s.walk);
  for (const k of ['burrow', 'climb', 'fly', 'swim']) if (s[k]) parts.push(`${k} ${s[k]}${k === 'fly' && s.hover ? ' (hover)' : ''}`);
  return parts.join(', ');
}

/** "(Recharge 5-6)" / "(3/Day)" / "(Recharges after a Short or Long Rest)" —
 *  the limit the book prints after the name. Throws on a shape it doesn't
 *  know, so a data update can't silently drop a dragon's breath recharge. */
function usage(u) {
  if (!u) return '';
  if (u.type === 'recharge on roll') return u.min_value >= 6 ? ' (Recharge 6)' : ` (Recharge ${u.min_value}-6)`;
  if (u.type === 'per day') return ` (${u.times}/Day)`;
  if (u.type === 'recharge after rest') {
    const rests = (u.rest_types ?? []).map((r) => r[0].toUpperCase() + r.slice(1));
    return ` (Recharges after a ${rests.join(' or ')} Rest)`;
  }
  throw new Error(`unknown usage shape: ${JSON.stringify(u)}`);
}

function entries(title, list) {
  if (!list?.length) return [];
  return [title, ...list.map((x) => `- ${x.name}${usage(x.usage)}. ${oneLine(x.desc)}`)];
}

function block(m) {
  const lines = [];
  const type = `${m.size} ${m.type}${m.subtype ? ` (${m.subtype})` : ''}, ${m.alignment}`;
  lines.push(`${m.name} — ${type}. CR ${crText(m.challenge_rating)} (${m.xp} XP), proficiency ${signed(m.proficiency_bonus)}.`);
  lines.push(`AC ${armorClass(m.armor_class)}. HP ${m.hit_points} (${m.hit_points_roll ?? m.hit_dice}). ${stop(`Speed ${speed(m.speed)}`)}`);
  lines.push(ABILITIES.map(([k, ab]) => `${ab} ${m[k]} (${signed(mod(m[k]))})`).join(', ') + '.');
  // All six saves, not just the proficient ones the book prints: the DM rolls
  // every monster save behind the screen, and a low-effort turn is exactly
  // where "no listed save means use the ability modifier" gets skipped.
  const profSave = new Map();
  const skills = [];
  for (const p of m.proficiencies ?? []) {
    const [kind, what] = p.proficiency.name.split(': ');
    if (kind === 'Saving Throw') profSave.set(what.trim().toUpperCase(), p.value);
    else if (kind === 'Skill') skills.push(`${what.trim()} ${signed(p.value)}`);
  }
  lines.push('Saving throws: ' + ABILITIES.map(([k, AB, Ab]) => `${Ab} ${signed(profSave.get(AB) ?? mod(m[k]))}`).join(', ') + '.');
  if (skills.length) lines.push(`Skills: ${skills.join(', ')}.`);
  const dmg = [
    ['Damage vulnerabilities', m.damage_vulnerabilities],
    ['Damage resistances', m.damage_resistances],
    ['Damage immunities', m.damage_immunities],
  ];
  for (const [label, list] of dmg) if (list?.length) lines.push(`${label}: ${list.join('; ')}.`);
  if (m.condition_immunities?.length) lines.push(`Condition immunities: ${m.condition_immunities.map((c) => c.name.toLowerCase()).join(', ')}.`);
  const senses = Object.entries(m.senses)
    .filter(([k]) => k !== 'passive_perception')
    .map(([k, v]) => `${k} ${v}`);
  senses.push(`passive Perception ${m.senses.passive_perception}`);
  lines.push(`Senses: ${senses.join(', ')}. ${stop(`Languages: ${m.languages || 'none'}`)}`);
  lines.push(...entries('Traits:', m.special_abilities));
  lines.push(...entries('Actions:', m.actions));
  lines.push(...entries('Reactions:', m.reactions));
  // Every legendary creature in SRD 5.1 takes 3 legendary actions; the data
  // carries the options but not the book's intro paragraph that says so.
  lines.push(...entries("Legendary actions (3 per round, one at a time, only at the end of another creature's turn; spent actions return at the start of its own turn):", m.legendary_actions));
  return lines.join('\n');
}

/** Extra names a DM is likely to write for a creature whose SRD name is
 *  awkward: "Vampire, Vampire Form" is just "vampire" at the table, and
 *  "Deep Gnome (Svirfneblin)" is either half. Only aliases that no other
 *  monster's own name already claims. */
function aliases(m, allNames) {
  const out = [];
  const comma = m.name.match(/^([^,]+), (.+) Form$/);
  if (comma) {
    const [, base, form] = comma;
    // A shapechanger's default block: the one named after itself (Vampire),
    // else the hybrid form, which is how a lycanthrope usually fights.
    const forms = monsters.filter((x) => x.name.startsWith(`${base}, `)).map((x) => x.name);
    const preferred = forms.find((f) => f === `${base}, ${base} Form`) ?? forms.find((f) => f.endsWith('Hybrid Form')) ?? forms[0];
    if (m.name === preferred) out.push(base);
    if (form !== base) out.push(`${base} in ${form.toLowerCase()} form`, `${base} ${form.toLowerCase()} form`);
  }
  const paren = m.name.match(/^(.+) \((.+)\)$/);
  // Both halves or neither: "Giant Rat (Diseased)" can't lend "Giant Rat" (a
  // monster of its own), and "Diseased" alone names nothing.
  if (paren && ![paren[1], paren[2]].some((part) => allNames.has(part.toLowerCase()))) out.push(paren[1], paren[2]);
  return out;
}

const allNames = new Set(monsters.map((m) => m.name.toLowerCase()));
const rows = monsters
  .slice()
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((m) => {
    const row = { name: m.name, cr: crText(m.challenge_rating) };
    const al = aliases(m, allNames);
    if (al.length) row.aliases = al;
    row.block = block(m);
    return row;
  });

const header = `/**
 * GENERATED by scripts/build-srd-monsters.mjs — do not edit by hand; rerun it.
 *
 * Every monster in the 2014 System Reference Document (SRD 5.1) as a compact
 * stat block, handed to the live DM when that creature joins a fight
 * (src/utils/monsterStatBlocks.ts).
 *
 * This work includes material taken from the System Reference Document 5.1
 * ("SRD 5.1") by Wizards of the Coast LLC and available at
 * https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is
 * licensed under the Creative Commons Attribution 4.0 International License
 * available at https://creativecommons.org/licenses/by/4.0/legalcode.
 *
 * Structured source: 5e-bits/5e-database (MIT), src/2014/en/5e-SRD-Monsters.json.
 */
`;

const body = `export interface SrdMonster {
  /** The SRD's own name, e.g. "Goblin", "Adult Red Dragon", "Vampire, Bat Form". */
  name: string;
  /** Challenge rating as printed: "1/4", "5", "24". */
  cr: string;
  /** Other names that unambiguously mean this creature at the table. */
  aliases?: string[];
  /** The full stat block as plain text. */
  block: string;
}

export const SRD_MONSTERS: SrdMonster[] = ${JSON.stringify(rows, null, 1)};
`;

writeFileSync(out, header + '\n' + body);
console.log(`wrote ${rows.length} monsters, ${(Buffer.byteLength(header + body) / 1024).toFixed(0)} KB -> ${path.relative(process.cwd(), out)}`);
