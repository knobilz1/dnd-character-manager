import { create } from 'zustand';

/**
 * useDmSheetOfferStore — "the DM has a newer copy of your character".
 *
 * The week after someone misses a session, their own device holds a sheet
 * that predates everything that happened to their character: a whole night of
 * damage, spent slots and loot lives only on the DM's machine, because whoever
 * ran them was pushing from a different device. The moment the returning
 * player reconnects, their untouched sheet would push straight over it.
 *
 * The DM reports the `updatedAt` of its copy on the narration poll that
 * already runs (see useDmNarrationFeed) — one integer, so nothing heavy moves
 * until the player actually accepts. This store is just the handoff between
 * that poll and the banner on the sheet.
 *
 * Deliberately an OFFER, never an automatic pull. A player who levelled up or
 * bought gear between sessions would otherwise have that silently replaced by
 * the DM's copy — the same bug in the other direction, and harder to notice.
 *
 * Not persisted: it's a fact about right now, re-derived on the next poll.
 */
interface DmSheetOfferState {
  /** The DM's copy of the character whose sheet is currently open. */
  remote: { name: string; updatedAt: number } | null;
  /** A remote timestamp the player has already declined, so it stops asking. */
  declined: number;
  setRemote: (name: string, updatedAt: number | null) => void;
  decline: () => void;
  /** Undo a decline — the player changed their mind. Without this "Keep mine" is a
   *  one-way door: nothing asks again until the DM's copy happens to move. */
  reopen: () => void;
}

/** Whether the DM holds a copy of this character that this device has never had:
 *  newer than the sheet as opened AND newer than this device's own last save.
 *
 *  The last save is the one that matters. Saving stamps only the library's copy,
 *  and that copy is what useDmPushSync sends, so after any edit the DM's copy IS
 *  this device's last push. Compared against the open sheet alone, it looked newer,
 *  and every time the DM republished (campaign load, roll call, End Session) the
 *  player was asked to sync their own sheet back. */
export function dmCopyIsNewer(
  remote: { name: string; updatedAt: number } | null,
  character: { name: string; updatedAt?: number },
  savedAt: number,
): boolean {
  return !!remote
    && remote.name.trim().toLowerCase() === character.name.trim().toLowerCase()
    && remote.updatedAt > Math.max(character.updatedAt ?? 0, savedAt);
}

export const useDmSheetOfferStore = create<DmSheetOfferState>()((set, get) => ({
  remote: null,
  declined: 0,

  setRemote: (name, updatedAt) => {
    const cur = get().remote;
    if (updatedAt == null) {
      if (cur) set({ remote: null });
      return;
    }
    // Same values every 3 seconds otherwise — don't churn subscribers.
    if (cur && cur.name === name && cur.updatedAt === updatedAt) return;
    set({ remote: { name, updatedAt } });
  },

  decline: () => set((s) => ({ declined: s.remote?.updatedAt ?? s.declined })),

  reopen: () => set({ declined: 0 }),
}));
