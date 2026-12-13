import React from 'react';
import { useDmUpdateNoticeStore } from '../store/useDmUpdateNoticeStore';

/** "From the DM: 12 fire damage — HP 27 → 15", shown when the DM's changes land on
 *  this sheet (see applyDmSheetUpdates.ts). Long enough to read across the table,
 *  then it goes; a click dismisses it early. A newer note restarts the clock.
 *  Bottom-left, over the read-only skills column: top-right covered Level Up and the
 *  rest buttons, and bottom-right is the sync status and the dice button. Narrow
 *  enough to stay inside that column, clear of the Damage button beside it. */
export function DmUpdateNotice() {
  const notice = useDmUpdateNoticeStore((s) => s.notice);
  const dismiss = useDmUpdateNoticeStore((s) => s.dismiss);

  React.useEffect(() => {
    if (!notice) return;
    const t = setTimeout(dismiss, 12000);
    return () => clearTimeout(t);
  }, [notice, dismiss]);

  if (!notice) return null;
  return (
    <div
      role="status"
      onClick={dismiss}
      className="fixed bottom-4 left-4 max-w-[16rem] bg-slate-800 border border-amber-500/60 border-l-4 rounded-lg px-4 py-3 text-sm text-slate-100 shadow-lg cursor-pointer z-50"
    >
      {notice.text}
    </div>
  );
}
