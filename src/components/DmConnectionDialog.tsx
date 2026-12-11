import React from 'react';
import { useSettingsStore } from '../store/useSettingsStore';
import { Dialog, Button } from './ui';
import { cn } from '../utils/cn';

/**
 * The DM address and table PIN, editable right where a DM request needs them.
 *
 * Both used to be editable only in HomePage's Settings dialog. The PIN rotates
 * every time the DM restarts their app, so a player whose Send to DM bounced off
 * last week's PIN had to go Home → gear → fix it → back to the sheet → send
 * again, mid-session. This shows the same two fields in place, saves them to the
 * same settings that dialog edits, and hands the address back so the caller can
 * retry immediately.
 *
 * The store is written BEFORE onConfirm runs, and that ordering is what makes the
 * retry carry the new PIN: dmConnect's dmHeaders reads it from the store at call
 * time instead of taking it as an argument.
 */
interface DmConnectionDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Why the dialog is up: a failed request's message. Null/undefined for first-time setup. */
  error?: string | null;
  /** The field the player most likely has to fix: the PIN after a 401, the address otherwise. */
  focus?: 'address' | 'pin';
  confirmLabel: string;
  /** A retry is in flight; the confirm button says so and can't be pressed twice. */
  busy?: boolean;
  /** Called with the saved (trimmed) address, after both fields are saved. */
  onConfirm: (ip: string) => void;
  /** Extra context under the error, e.g. the spoken line waiting to be resent. */
  children?: React.ReactNode;
}

export function DmConnectionDialog({ open, onClose, title, ...form }: DmConnectionDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      {/* Dialog renders nothing while closed, so the form remounts on each open
          and starts from what's saved now, not from an abandoned draft. */}
      <DmConnectionForm onClose={onClose} {...form} />
    </Dialog>
  );
}

function DmConnectionForm({
  onClose, error, focus = 'address', confirmLabel, busy = false, onConfirm, children,
}: Omit<DmConnectionDialogProps, 'open' | 'title'>) {
  const setDmIp = useSettingsStore((s) => s.setDmIp);
  const setDmPin = useSettingsStore((s) => s.setDmPin);
  const [ipDraft, setIpDraft] = React.useState(() => useSettingsStore.getState().dmIp);
  const [pinDraft, setPinDraft] = React.useState(() => useSettingsStore.getState().dmPin);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const ip = ipDraft.trim();
    if (!ip || busy) return;
    setDmIp(ip);
    setDmPin(pinDraft);
    onConfirm(ip);
  }

  const pinFlagged = !!error && focus === 'pin';
  return (
    // A real form so Enter submits: the common case is "type the new PIN, hit Enter".
    <form onSubmit={submit}>
      {error ? (
        <p className="mb-4 rounded-lg border border-amber-800 bg-amber-950/60 px-3 py-2 text-sm text-amber-200">
          {error}
        </p>
      ) : (
        <p className="text-slate-400 text-sm mb-4">
          On game night, whoever's running the DM Console reads out an address like
          <span className="text-slate-200"> 192.168.1.50</span> and tonight's PIN. Both are
          shown on their DM Console screen. Enter them once and they're remembered.
        </p>
      )}
      {children}

      <label className="block text-xs text-slate-400 mb-1" htmlFor="dm-connection-address">
        DM address (IP or IP:port)
      </label>
      <input
        id="dm-connection-address"
        type="text"
        value={ipDraft}
        onChange={(e) => setIpDraft(e.target.value)}
        placeholder="192.168.1.50"
        autoFocus={focus === 'address'}
        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white text-sm mb-3 focus:outline-none focus:border-emerald-600"
      />

      <label className="block text-xs text-slate-400 mb-1" htmlFor="dm-connection-pin">Table PIN</label>
      <input
        id="dm-connection-pin"
        type="text"
        value={pinDraft}
        onChange={(e) => setPinDraft(e.target.value.toUpperCase())}
        // Selected on focus so typing tonight's PIN replaces last week's instead
        // of appending to it.
        onFocus={(e) => e.currentTarget.select()}
        placeholder="ABC123"
        maxLength={6}
        autoFocus={focus === 'pin'}
        autoCapitalize="characters"
        spellCheck={false}
        className={cn(
          'w-full bg-slate-900 border rounded-lg px-3 py-2 text-white text-sm mb-1 font-mono tracking-widest uppercase focus:outline-none focus:border-emerald-600',
          pinFlagged ? 'border-amber-600' : 'border-slate-700',
        )}
      />
      <p className="text-[11px] text-slate-500 mb-4">
        It changes every time the DM restarts their app. Leave it blank only if the DM has turned the PIN off.
      </p>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || !ipDraft.trim()}>
          {busy ? 'Sending…' : confirmLabel}
        </Button>
      </div>
    </form>
  );
}
