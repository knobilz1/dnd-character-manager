import { create } from 'zustand';

/**
 * The note a sheet shows when the DM's changes land on it ("From the DM: 12 fire
 * damage — HP 27 → 15"; see applyDmSheetUpdates.ts). Without it the HP would just
 * change under the player's hands, which reads as a bug. Not persisted: it's about
 * right now.
 */
interface DmUpdateNoticeState {
  notice: { id: number; text: string } | null;
  show: (text: string) => void;
  dismiss: () => void;
}

let nextId = 1;

export const useDmUpdateNoticeStore = create<DmUpdateNoticeState>()((set) => ({
  notice: null,
  show: (text) => set({ notice: { id: nextId++, text } }),
  dismiss: () => set({ notice: null }),
}));
