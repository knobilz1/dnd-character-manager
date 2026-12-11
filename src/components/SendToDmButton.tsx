import React from 'react';
import { Radio } from 'lucide-react';
import { useSettingsStore } from '../store/useSettingsStore';
import { sendCharacterToDM, DmPinError, pinRejectionMessage } from '../utils/dmConnect';
import { DmConnectionDialog } from './DmConnectionDialog';
import type { Character } from '../types';

/**
 * One-click "send this character to the DM" button, usable anywhere a
 * character is open (currently the character sheet header) without needing
 * to navigate back to HomePage first. If a DM address is already configured
 * (see useSettingsStore's dmIp, also editable in HomePage's Settings dialog),
 * this sends immediately and shows a transient status toast — same
 * zero-friction shape as TalkToDMButton. If no address is set yet, it asks for
 * the address and PIN inline (saved to Settings) rather than forcing a trip
 * elsewhere first — game night shouldn't require leaving the sheet you're on.
 *
 * A failed send opens that same dialog with the reason and a retry, instead of
 * a toast. It used to be a toast saying "Couldn't reach the DM", even when the
 * DM had answered and only the PIN was stale, which it is after every DM app
 * restart. The fix then took a trip to Home → Settings and back. Now a 401
 * focuses the PIN field and Enter retries the send.
 */
export function SendToDmButton({ character }: { character: Character }) {
  const dmIp = useSettingsStore((s) => s.dmIp);
  const addDmSyncedCharacter = useSettingsStore((s) => s.addDmSyncedCharacter);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  /** Why the dialog is open: the last send's failure, or null for first-time setup. */
  const [failure, setFailure] = React.useState<{ message: string; pin: boolean } | null>(null);
  const [sending, setSending] = React.useState(false);
  const [status, setStatus] = React.useState<string | null>(null);
  const name = character.name || 'character';

  // The dialog stays open (showing "Sending…") while a retry from it is in flight:
  // this request is a few seconds at most, and closing it only to reopen it on a
  // still-wrong PIN would make it flicker. TalkToDMButton closes first because its
  // request can block for minutes waiting on the DM's reply.
  async function send(ip: string) {
    setSending(true);
    setStatus(`Sending ${name}…`);
    try {
      await sendCharacterToDM(character, ip);
      addDmSyncedCharacter(character.id);
      setDialogOpen(false);
      setFailure(null);
      setStatus(`✅ Sent ${name} to the DM.`);
    } catch (e) {
      const pin = e instanceof DmPinError;
      setFailure({
        pin,
        message: pin
          ? pinRejectionMessage()
          : `Couldn't send ${name} to the DM at ${ip}. ${e instanceof Error ? e.message : ''}`.trim(),
      });
      setStatus(null);
      setDialogOpen(true);
    } finally {
      setSending(false);
    }
  }

  function handleClick() {
    setStatus(null);
    if (dmIp.trim()) { void send(dmIp); return; }
    setFailure(null);
    setDialogOpen(true);
  }

  return (
    <>
      <button
        onClick={handleClick}
        disabled={sending}
        title="Send to DM"
        className="p-1.5 rounded text-slate-500 hover:text-emerald-400 transition-colors disabled:opacity-50"
      >
        <Radio size={18} />
      </button>
      {/* Hidden while the dialog is up: it would sit under the backdrop, and the
          dialog is already showing the same outcome. */}
      {status && !dialogOpen && (
        <div
          onClick={() => setStatus(null)}
          className="fixed bottom-4 right-4 max-w-sm bg-slate-800 border border-slate-600 rounded-lg px-4 py-3 text-sm text-slate-200 shadow-lg cursor-pointer z-50"
        >
          {status}
        </div>
      )}
      {/* Titled "Send to DM" on purpose: the DM Console tells players to enter
          its address in their app's "Send to DM" dialog. */}
      <DmConnectionDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Send to DM"
        error={failure?.message}
        focus={failure?.pin ? 'pin' : 'address'}
        confirmLabel={failure ? 'Save & retry' : 'Send'}
        busy={sending}
        onConfirm={(ip) => void send(ip)}
      />
    </>
  );
}
