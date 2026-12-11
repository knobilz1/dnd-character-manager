import React from 'react';
import { Mic, Square } from 'lucide-react';
import { useDmConnection } from '../hooks/useDmConnection';
import { useSettingsStore } from '../store/useSettingsStore';
import { startRecording, stopAndTranscribe, warmupSTT } from '../utils/dmSpeech';
import { sendTalkToDM, DmPinError, pinRejectionMessage } from '../utils/dmConnect';
import { cn } from '../utils/cn';
import { DmConnectionDialog } from './DmConnectionDialog';

/**
 * TalkToDMButton — lets a player push one spoken line straight to the DM's
 * table from their own character sheet, without ever opening the DM Console
 * themselves. Always rendered (not hidden) so it's a stable, findable part of
 * the sheet header — previously this returned null whenever unreachable,
 * which meant the button just silently disappeared with zero explanation of
 * why, easy to mistake for "this feature doesn't exist." When unreachable it
 * stays clickable rather than truly disabled: clicking it opens the shared
 * address + PIN dialog (pre-filled with whatever's already set) so a missing
 * or wrong address can be fixed right there, without navigating to Settings,
 * the same dialog SendToDmButton uses. A line the DM refuses over the PIN
 * opens it too, and saving resends that line. The probe that decides
 * "connected" carries no PIN, so a stale PIN never shows up as unreachable; it
 * only surfaces when a line is refused. The DM's reply is spoken aloud on the
 * DM's machine — this button doesn't play anything back locally.
 */
export function TalkToDMButton({ characterName }: { characterName: string }) {
  const connected = useDmConnection();
  const dmIp = useSettingsStore((s) => s.dmIp);
  const [listening, setListening] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<string | null>(null);
  const [connectOpen, setConnectOpen] = React.useState(false);
  /** Why the connection dialog is open: a PIN refusal's message, or null for plain setup. */
  const [connectError, setConnectError] = React.useState<string | null>(null);
  /** A transcribed line the DM refused over the PIN. Kept so saving the right PIN
   *  resends it, instead of making the player find the mic and say it all again. */
  const [unsent, setUnsent] = React.useState<string | null>(null);
  /** Non-null while a "the DM Console just went unreachable" banner should
   *  show. Separate from `status` (that one's for a single talk-turn's own
   *  outcome) so a stale reply from before the drop doesn't get silently
   *  overwritten by, or itself clobber, the disconnect notice. */
  const [disconnectNotice, setDisconnectNotice] = React.useState<string | null>(null);
  /** Whether useDmConnection has EVER reported true this component's
   *  lifetime — guards against firing the notice on first mount (not
   *  reachable yet, e.g. no dmIp set at all) or before the very first poll
   *  resolves, both of which are "never connected," not "disconnected." */
  const everConnectedRef = React.useRef(false);

  React.useEffect(() => {
    if (connected) {
      everConnectedRef.current = true;
      setDisconnectNotice(null);
      warmupSTT().catch(() => {});
    } else if (everConnectedRef.current) {
      setDisconnectNotice(
        dmIp.trim()
          ? `Lost connection to the DM (${dmIp}) — check that the DM Console is still open.`
          : 'Lost connection to the DM.'
      );
    }
  }, [connected, dmIp]);

  /** Sends one transcribed line and reports the DM's reply. A PIN refusal opens
   *  the connection dialog with the line held for resending; anything else is
   *  reported in the status bubble as before. */
  async function deliver(text: string, ip: string) {
    setBusy(true);
    // The request can now sit for a while (server-side blocks for the
    // real reply, see below) — show something other than a frozen
    // button while it's in flight, especially if queued behind others.
    setStatus('Waiting for the DM…');
    try {
      // Blocks until the DM Console actually processes this line (see
      // party_listener.rs's /talk handler + dmConnect.ts) — so `reply` is
      // the DM's real spoken response, not just a delivery ack. Falls back
      // to a generic confirmation only if the DM Console never got to it
      // in time (still queued behind other turns) or was interrupted.
      const reply = await sendTalkToDM(text, characterName, ip);
      setUnsent(null);
      setStatus(reply ? `DM: ${reply}` : 'Sent to the DM.');
    } catch (e) {
      if (e instanceof DmPinError) {
        setUnsent(text);
        setConnectError(pinRejectionMessage());
        setStatus(null);
        setConnectOpen(true);
      } else {
        setStatus(e instanceof Error ? e.message : "Couldn't reach the DM.");
      }
    } finally {
      setBusy(false);
    }
  }

  // Rendered in both branches below. Saving changes the address, which can flip
  // `connected` and swap branches while the dialog is open, so it can't live in
  // just one of them.
  //
  // Closes before resending, unlike SendToDmButton's: a /talk can block for
  // minutes until the DM actually replies, far too long to hold a dialog open.
  // A still-wrong PIN simply reopens it.
  const connectDialog = (
    <DmConnectionDialog
      open={connectOpen}
      onClose={() => { setConnectOpen(false); setUnsent(null); }}
      title={unsent ? 'Talk to the DM' : 'DM address'}
      error={connectError}
      focus={connectError ? 'pin' : 'address'}
      confirmLabel={unsent ? 'Save & resend' : 'Save'}
      onConfirm={(ip) => {
        setConnectOpen(false);
        if (unsent) void deliver(unsent, ip);
      }}
    >
      {unsent && (
        <p className="mb-4 text-xs text-slate-400">
          Not delivered yet: <span className="text-slate-200 italic">“{unsent}”</span>
        </p>
      )}
    </DmConnectionDialog>
  );

  if (!connected) {
    const reason = dmIp.trim()
      ? `Can't reach the DM at ${dmIp} — is the DM Console open? Click to change the address.`
      : 'Set a DM address to talk to the DM. Click to set one.';
    return (
      <div className="relative">
        <button
          onClick={() => { setConnectError(null); setUnsent(null); setConnectOpen(true); }}
          title={reason}
          className="p-1.5 rounded text-slate-600 hover:text-slate-300 transition-colors"
        >
          <Mic size={18} />
        </button>
        {/* Only ever set right after a real connected→disconnected transition
         *  (see the effect above) — a table that was never connected in the
         *  first place just gets the quiet hover title above, not a banner
         *  announcing a "loss" that never happened. */}
        {disconnectNotice && (
          <div className="absolute right-0 top-8 z-50 w-72 rounded bg-amber-950 border border-amber-800 p-2 text-[11px] text-amber-200 shadow-lg">
            {disconnectNotice}
            <button className="ml-2 text-amber-500 hover:text-white" onClick={() => setDisconnectNotice(null)}>✕</button>
          </div>
        )}
        {connectDialog}
      </div>
    );
  }

  async function toggle() {
    setStatus(null);
    if (!listening) {
      try {
        await startRecording();
        setListening(true);
      } catch (e) {
        setStatus(e instanceof Error ? e.message : 'Could not access the microphone.');
      }
      return;
    }

    setListening(false);
    setBusy(true);
    let text: string;
    try {
      text = await stopAndTranscribe();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not transcribe that.');
      setBusy(false);
      return;
    }
    // Same silent-nothing as the DM console had: an empty transcription used to
    // fall out of this `if` with no branch, so a muted mic was indistinguishable
    // from a working one that sent something.
    if (!text) {
      setStatus('Nothing was heard — check your microphone and try again.');
      setBusy(false);
      return;
    }
    await deliver(text, dmIp);
  }

  return (
    <div className="relative">
      <button
        onClick={toggle}
        disabled={busy}
        title="Talk to the DM"
        className={cn(
          'p-1.5 rounded transition-colors',
          listening ? 'text-red-400 hover:text-red-300' : 'text-slate-500 hover:text-emerald-400',
        )}
      >
        {listening ? <Square size={18} /> : <Mic size={18} />}
      </button>
      {status && (
        <div className="absolute right-0 top-8 z-50 w-72 max-h-56 overflow-y-auto rounded bg-slate-800 border border-slate-700 p-2 text-[11px] text-slate-300 shadow-lg">
          {status}
          <button className="ml-2 text-slate-500 hover:text-white" onClick={() => setStatus(null)}>✕</button>
        </div>
      )}
      {connectDialog}
    </div>
  );
}
