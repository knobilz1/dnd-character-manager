import type { Condition } from '../types';
import { useCharacterStore } from '../store/useCharacterStore';
import { updatesAfter, type DmSheetUpdate, type SheetChange } from './dmSheetUpdates';

/**
 * applyDmSheetUpdates.ts — the player's side of dmSheetUpdates.ts: the DM's changes
 * applied to the sheet that is open, through the sheet's OWN actions.
 *
 * Not a recomputation of the DM's numbers. The DM's copy is a simpler model of the
 * character; the sheet knows the rest — a druid in Wild Shape takes the hit on the
 * beast's HP, damage to a concentrating caster raises the Constitution-save prompt,
 * a hit at 0 HP marks a failed death save. Going through damageHP and friends gives
 * the player exactly what the same click on their own sheet would have.
 *
 * Applying is idempotent: the sheet's `dmSync` cursor moves past each update as it
 * lands, so a poll that brings the same update twice applies it once.
 */

const CONDITIONS: Condition[] = [
  'Blinded', 'Charmed', 'Deafened', 'Exhaustion', 'Frightened', 'Grappled', 'Incapacitated',
  'Invisible', 'Paralyzed', 'Petrified', 'Poisoned', 'Prone', 'Restrained', 'Stunned', 'Unconscious',
];

/** The sheet's own spelling of a condition the DM named ("poisoned" → "Poisoned"), or
 *  null for one the sheet doesn't track (the DM may write "blessed"). */
export function sheetCondition(name: string): Condition | null {
  const key = name.trim().toLowerCase();
  return CONDITIONS.find((c) => c.toLowerCase() === key) ?? null;
}

/** Applies every update the open sheet hasn't taken yet and returns a one-line note
 *  for the player, or null when there was nothing new for this sheet. Only touches the
 *  sheet if it is the character the updates are for. */
export function applyDmUpdatesToOpenSheet(characterName: string, updates: DmSheetUpdate[]): string | null {
  const store = useCharacterStore.getState();
  const start = store.character;
  const same = (n: string) => n.trim().toLowerCase() === characterName.trim().toLowerCase();
  if (!start || !same(start.name)) return null;
  const fresh = updatesAfter(updates.filter((u) => same(u.name)), start.dmSync);
  if (!fresh.length) return null;

  const hpBefore = start.activeWildShape ? start.activeWildShape.currentHp : start.currentHP;
  const parts: string[] = [];
  for (const update of fresh) {
    for (const change of update.changes) {
      const note = applyChange(change);
      if (note) parts.push(note);
    }
  }
  const last = fresh[fresh.length - 1];
  useCharacterStore.setState((s) => (s.character
    ? { character: { ...s.character, dmSync: { epoch: last.epoch, seq: last.seq } } }
    : s));

  const end = useCharacterStore.getState().character!;
  // Read from the sheet itself, not added up from the changes: resistance, temp HP
  // and Wild Shape all change what a "12 damage" actually costs.
  const hpAfter = end.activeWildShape ? end.activeWildShape.currentHp : end.currentHP;
  // When the form drops, "before" is the beast's HP and "after" the druid's, so an
  // arrow between them would read as a heal. Say where the druid stands instead.
  const dropped = !!start.activeWildShape && !end.activeWildShape;
  const hpNote = dropped
    ? ` — Wild Shape dropped, HP ${end.currentHP} of ${end.maxHP}`
    : hpAfter !== hpBefore ? ` — HP ${hpBefore} → ${hpAfter}` : '';
  return `From the DM: ${parts.join(', ')}${hpNote}`;
}

/** One change through the sheet's own action, re-reading the store every time
 *  because the previous change may have moved it. Returns how to say it. */
function applyChange(change: SheetChange): string {
  const store = useCharacterStore.getState();
  const c = store.character!;
  switch (change.kind) {
    case 'damage': {
      if (c.activeWildShape) store.damageWildShape(change.amount);
      else store.damageHP(change.amount, change.damageType);
      return `${change.amount}${change.damageType ? ` ${change.damageType}` : ''} damage`;
    }
    case 'heal':
      if (c.activeWildShape) store.healWildShape(change.amount);
      else store.healHP(change.amount);
      return `healed ${change.amount}`;
    case 'tempHp':
      store.setTempHP(change.amount);
      return `${change.amount} temporary HP`;
    case 'addCondition': {
      const cond = sheetCondition(change.condition);
      if (!cond) return `${change.condition} (not one your sheet tracks)`;
      store.addCondition(cond);
      return `now ${cond}`;
    }
    case 'removeCondition': {
      const cond = sheetCondition(change.condition);
      if (!cond) return `no longer ${change.condition}`;
      store.removeCondition(cond);
      return `no longer ${cond}`;
    }
    case 'exhaustion':
      store.setExhaustion(change.level as 0 | 1 | 2 | 3 | 4 | 5 | 6);
      return `exhaustion level ${change.level}`;
    case 'inspiration':
      if (!!c.inspiration !== change.value) store.toggleInspiration();
      return change.value ? 'gained inspiration' : 'inspiration used';
  }
}
