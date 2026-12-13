/**
 * An unfinished fight, saved to the campaign folder (campaign.rs's active_battle.json)
 * so the table can stop mid-fight and pick it up next session — or after the app is
 * closed, crashes, or the DM switches campaigns and back.
 *
 * Before this the Active Battle Log was React state only. Ending the session cleared
 * it and closing the app lost it, and either way the next sitting starts a brand-new
 * DM conversation: no round, no turn order, no hit points, no positions, nothing but a
 * prose recap to reconstruct a fight from. That is what "the DM is bad at continuing a
 * fight we left in the middle of" was.
 *
 * Saved on every change and deleted only when the fight really ends (endBattle, or the
 * DM's own End button), so a session ending is never mistaken for a fight ending.
 */
import { sanitizeBattleLog, isPlacedEffect, type BattleLog, type PlacedEffect } from './dmActions';

export interface SavedBattle {
  version: 1;
  /** ISO timestamp of the last change. */
  savedAt: string;
  battleLog: BattleLog;
  /** Spell areas standing on the map (grid mode) — part of where the fight stood. */
  placedEffects: PlacedEffect[];
}

/** What to write for the fight as it stands, or null when there is no fight to keep (the
 *  DM removed the last combatant without ending it — nothing is left to resume). */
export function serializeBattle(log: BattleLog | null, placedEffects: PlacedEffect[], now: Date = new Date()): string | null {
  if (!log?.combatants.length) return null;
  const saved: SavedBattle = { version: 1, savedAt: now.toISOString(), battleLog: log, placedEffects };
  return JSON.stringify(saved);
}

/** The saved fight, or null for none / unreadable. Validated with the same checks the DM's
 *  own battleLog actions go through, since the file is on disk and could be anything. An
 *  invalid spell area is dropped on its own rather than costing the whole fight. */
export function parseSavedBattle(json: string | null | undefined): SavedBattle | null {
  if (!json?.trim()) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown }).version !== 1) return null;
  const r = raw as { savedAt?: unknown; battleLog?: unknown; placedEffects?: unknown };
  const battleLog = sanitizeBattleLog(r.battleLog);
  if (!battleLog) return null;
  return {
    version: 1,
    savedAt: typeof r.savedAt === 'string' ? r.savedAt : '',
    battleLog,
    placedEffects: Array.isArray(r.placedEffects) ? r.placedEffects.filter(isPlacedEffect) : [],
  };
}

/** The one-time note on the first turn of a NEW DM conversation that inherits a fight —
 *  a fresh sitting, or the app reopened mid-fight. The battle log itself goes every
 *  turn; this tells the DM it is a fight in progress, not one to start. */
export const RESUMED_FIGHT_NOTE =
  '(This fight was left unfinished when the table last stopped, and is being picked up again now. '
  + 'The battle log below is exactly where it stood. Resume it from there: the same round, the same '
  + "creature's turn, the same hit points, conditions and positions. Don't restart it, re-roll "
  + 'initiative, or narrate it as a new encounter. Open with a sentence or two reminding the table '
  + "where things stand, then put it to whoever's turn it is.)";
