import type { Character, DamageType } from '../types';
import { applyDmActions, findPartyIndex, MAX_PLAUSIBLE_AMOUNT, type DmActionSet } from './dmActions';
import { hasKnownHp } from './partyHp';

/**
 * dmSheetUpdates.ts — the DM's changes to a character, on their way to its sheet.
 *
 * The DM applies damage, healing and conditions to its OWN copy of each party
 * member (applyDmActions), and that used to be the end of it: nothing told the
 * player's sheet. Worse, the player's sheet is pushed whole on every edit
 * (useDmPushSync), so ticking off a spell slot before marking the ogre's 12
 * damage quietly put the DM's copy back to full HP, and the DM ruled the next
 * turn as if the hit never landed.
 *
 * Now every change the DM applies to a character becomes a numbered update:
 *   - the DM's console records it here and hands it to the LAN listener;
 *   - the sheet picks it up on the narration poll it already runs every 3s and
 *     applies it with its own actions (applyDmSheetUpdates.ts), so resistance,
 *     temp HP, Wild Shape and the concentration-save prompt all work as if the
 *     player had clicked;
 *   - the sheet records the last update it took in `Character.dmSync`, which rides
 *     along on every push. A push that arrives WITHOUT an update the DM has since
 *     applied gets that update put back on top (reapplyPendingDmUpdates) instead of
 *     erasing it.
 *
 * Numbering restarts with each run of the DM's app, so every update also carries
 * that run's `epoch`; a sheet whose cursor is from another run has taken none of
 * this run's updates.
 */

export type SheetChange =
  | { kind: 'damage'; amount: number; damageType?: DamageType }
  | { kind: 'heal'; amount: number }
  | { kind: 'tempHp'; amount: number }
  | { kind: 'addCondition'; condition: string }
  | { kind: 'removeCondition'; condition: string }
  | { kind: 'exhaustion'; level: number }
  | { kind: 'inspiration'; value: boolean };

export interface DmSheetUpdate {
  epoch: string;
  seq: number;
  /** The party member's name exactly as the DM's copy has it. */
  name: string;
  changes: SheetChange[];
}

export type DmSyncCursor = Character['dmSync'];

const clampAmount = (n: number) => Math.max(0, Math.min(MAX_PLAUSIBLE_AMOUNT, n));

/** What a turn's dm-actions changed, per character — the same changes applyDmActions
 *  just made to `before` to produce `after`, with the same name matching and the same
 *  clamping. A character whose copy didn't change gets nothing (an action for an
 *  unknown name, or a condition they already had). HP changes for a copy with no HP
 *  are left out: the DM skipped them too (see applyDmActions' withKnownHp). */
export function sheetChangesFromTurn(
  actions: DmActionSet,
  before: Character[],
  after: Character[],
): { name: string; changes: SheetChange[] }[] {
  const byIndex = new Map<number, SheetChange[]>();
  const add = (name: string, change: SheetChange, needsHp = false) => {
    const i = findPartyIndex(before, name);
    if (i === -1 || before[i] === after[i]) return;
    if (needsHp && !hasKnownHp(before[i])) return;
    const list = byIndex.get(i) ?? [];
    list.push(change);
    byIndex.set(i, list);
  };
  for (const { name, amount, type } of actions.damage ?? []) {
    add(name, { kind: 'damage', amount: clampAmount(amount), ...(type ? { damageType: type } : {}) }, true);
  }
  for (const { name, amount } of actions.heal ?? []) add(name, { kind: 'heal', amount: clampAmount(amount) }, true);
  for (const { name, amount } of actions.tempHp ?? []) add(name, { kind: 'tempHp', amount: clampAmount(amount) });
  for (const { name, condition } of actions.addCondition ?? []) add(name, { kind: 'addCondition', condition });
  for (const { name, condition } of actions.removeCondition ?? []) add(name, { kind: 'removeCondition', condition });
  for (const { name, level } of actions.exhaustion ?? []) add(name, { kind: 'exhaustion', level: Math.max(0, Math.min(6, level)) });
  for (const { name, value } of actions.inspiration ?? []) add(name, { kind: 'inspiration', value });
  return [...byIndex].sort(([a], [b]) => a - b).map(([i, changes]) => ({ name: before[i].name, changes }));
}

/** One update's changes as a dm-action set again, so the DM's side re-applies them
 *  through applyDmActions — the code that applied them the first time. */
export function changesToActions(name: string, changes: SheetChange[]): DmActionSet {
  const set: DmActionSet = {};
  for (const c of changes) {
    switch (c.kind) {
      case 'damage': (set.damage ??= []).push({ name, amount: c.amount, ...(c.damageType ? { type: c.damageType } : {}) }); break;
      case 'heal': (set.heal ??= []).push({ name, amount: c.amount }); break;
      case 'tempHp': (set.tempHp ??= []).push({ name, amount: c.amount }); break;
      case 'addCondition': (set.addCondition ??= []).push({ name, condition: c.condition }); break;
      case 'removeCondition': (set.removeCondition ??= []).push({ name, condition: c.condition }); break;
      case 'exhaustion': (set.exhaustion ??= []).push({ name, level: c.level }); break;
      case 'inspiration': (set.inspiration ??= []).push({ name, value: c.value }); break;
    }
  }
  return set;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The updates a sheet at `cursor` hasn't taken yet, oldest first. */
export function updatesAfter(updates: DmSheetUpdate[], cursor: DmSyncCursor): DmSheetUpdate[] {
  return updates
    .filter((u) => !cursor || u.epoch !== cursor.epoch || u.seq > cursor.seq)
    .sort((a, b) => a.seq - b.seq);
}

/** DM side: a sheet just arrived from a player's device. Put back on top of it every
 *  update the DM has applied to this character that the sheet doesn't have yet — it
 *  was saved before that update reached it, and taking it as-is would erase the hit. */
export function reapplyPendingDmUpdates(sheet: Character, log: DmSheetUpdate[]): Character {
  const pending = updatesAfter(log.filter((u) => sameName(u.name, sheet.name)), sheet.dmSync);
  let c = sheet;
  for (const u of pending) c = applyDmActions([c], changesToActions(c.name, u.changes)).updated[0];
  return c;
}

/** The DM console's record of this app run's updates. Module-level rather than
 *  component state, so leaving the console and coming back mid-session doesn't
 *  forget what is still on its way to a sheet. Bounded: a sheet that has been closed
 *  through this many changes takes the rest from the DM's copy at the next sync. */
export function createDmUpdateLog(epoch: string = newEpoch(), cap = 500) {
  let seq = 0;
  const list: DmSheetUpdate[] = [];
  return {
    epoch,
    record(name: string, changes: SheetChange[]): DmSheetUpdate {
      const update = { epoch, seq: ++seq, name, changes };
      list.push(update);
      if (list.length > cap) list.shift();
      return update;
    },
    all(): DmSheetUpdate[] {
      return list;
    },
  };
}

function newEpoch(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const dmUpdateLog = createDmUpdateLog();

/** Validates updates arriving over the network before the sheet acts on them. Anything
 *  malformed is dropped whole, never half-applied. */
export function parseDmSheetUpdates(raw: unknown): DmSheetUpdate[] {
  if (!Array.isArray(raw)) return [];
  const out: DmSheetUpdate[] = [];
  for (const u of raw) {
    if (!u || typeof u !== 'object') continue;
    const { epoch, seq, name, changes } = u as Record<string, unknown>;
    if (typeof epoch !== 'string' || typeof seq !== 'number' || typeof name !== 'string' || !Array.isArray(changes)) continue;
    const parsed = changes.map(parseChange);
    if (parsed.some((c) => c === null)) continue;
    out.push({ epoch, seq, name, changes: parsed as SheetChange[] });
  }
  return out;
}

function parseChange(raw: unknown): SheetChange | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  switch (c.kind) {
    case 'damage': {
      const amount = num(c.amount);
      if (amount === null) return null;
      return { kind: 'damage', amount: clampAmount(amount), ...(typeof c.damageType === 'string' ? { damageType: c.damageType as DamageType } : {}) };
    }
    case 'heal':
    case 'tempHp': {
      const amount = num(c.amount);
      return amount === null ? null : { kind: c.kind, amount: clampAmount(amount) };
    }
    case 'addCondition':
    case 'removeCondition':
      return typeof c.condition === 'string' ? { kind: c.kind, condition: c.condition } : null;
    case 'exhaustion': {
      const level = num(c.level);
      return level === null ? null : { kind: 'exhaustion', level: Math.max(0, Math.min(6, Math.round(level))) };
    }
    case 'inspiration':
      return typeof c.value === 'boolean' ? { kind: 'inspiration', value: c.value } : null;
    default:
      return null;
  }
}
