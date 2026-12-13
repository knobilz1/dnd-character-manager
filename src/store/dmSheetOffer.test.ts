import { describe, it, expect } from 'vitest';
import { dmCopyIsNewer } from './useDmSheetOfferStore';

/**
 * "The DM has a newer copy of your character" exists for one case: the player
 * missed a session and someone else ran them, so the DM holds a night this device
 * never saw. Reported live: it also popped several times a night for players who
 * were sitting right there, because the DM's copy was their own last push.
 */
describe('when the DM really has a newer copy', () => {
  const opened = 1_000;  // the sheet as it was opened
  const sheet = { name: 'Ellara', updatedAt: opened };

  it('is not newer when it is this device\'s own last save coming back', () => {
    // Edited at 2,000: the library copy is stamped 2,000 and that copy is what was pushed.
    expect(dmCopyIsNewer({ name: 'Ellara', updatedAt: 2_000 }, sheet, 2_000)).toBe(false);
    // Or an older push, from before a later edit.
    expect(dmCopyIsNewer({ name: 'Ellara', updatedAt: 1_500 }, sheet, 2_000)).toBe(false);
  });

  it('is newer when someone else changed it after this device last saved', () => {
    expect(dmCopyIsNewer({ name: 'Ellara', updatedAt: 3_000 }, sheet, 2_000)).toBe(true);
    // A sheet opened and never edited has nothing newer than when it was opened.
    expect(dmCopyIsNewer({ name: 'Ellara', updatedAt: 3_000 }, sheet, opened)).toBe(true);
  });

  it('matches the name the way the DM keys it, and needs a copy at all', () => {
    expect(dmCopyIsNewer({ name: '  ellara ', updatedAt: 3_000 }, sheet, opened)).toBe(true);
    expect(dmCopyIsNewer({ name: 'Bram', updatedAt: 3_000 }, sheet, opened)).toBe(false);
    expect(dmCopyIsNewer(null, sheet, opened)).toBe(false);
  });
});
