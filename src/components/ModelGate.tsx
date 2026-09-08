import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { Button, Dialog } from './ui';
import { ModelConnectionSettings } from './ModelConnection';
import { useSettingsStore } from '../store/useSettingsStore';

/**
 * "You have no AI helper — add one?"
 *
 * Everything interesting in this app runs through a model: the DM's turns,
 * module import, campaign lore, session plans, battle maps, a generated
 * backstory. Without one connected, each of those used to fail in its own way
 * and its own wording, somewhere deep in a flow the user had already committed
 * to — a spinner, then an error naming a CLI they've never heard of.
 *
 * So the check happens BEFORE the work, once, in one place: `requireAi()`
 * returns false and raises this prompt, and "Connect one" drops the user
 * straight into the same settings panel the DM Console and the home page use.
 *
 * The dialog lives at app level (see `<ModelGate />` in App.tsx) rather than in
 * whichever page asked, because the asking page is often mid-flow and its own
 * dialog may be closing underneath.
 */

/**
 * Engines already confirmed ready, for the life of the process.
 *
 * `runTurn` calls the gate on EVERY turn, and the probe is not free: Codex
 * spawns `codex login status`, and Gemini's is a real model call costing about
 * five seconds — see `auth_probe_args`. Paying that per turn would put a
 * measurable pause into every exchange at a live table to re-answer a question
 * that had already been answered.
 *
 * Cached: every outcome that means PROCEED — confirmed-ready, and check-failed
 * (see the catch below). A definitive "not ready" is NOT cached, because that
 * one raises the prompt and the user is about to go fix it; re-checking after
 * they do is the whole point. Cleared whenever the connection panel closes, so
 * a fresh sign-in is noticed without waiting for a restart.
 */
const confirmed = new Set<string>();

/** claude_usage.rs's UsageSnapshot. `null` = not knowable (signed out, offline,
 *  or the undocumented endpoint changed) — never read that as "plenty left". */
export type UsageSnapshot = {
  kind: string;
  percent: number;
  severity: string;
  resets_at: string;
  /** Worth showing a banner for. Decided in claude_usage.rs — the same rule in
   *  two languages is exactly the drift these flags exist to prevent. */
  warn: boolean;
  /** Past the point where Claude should be spent on this — 90% of the 5-hour
   *  session window, 95% of a weekly one. Decided in claude_usage.rs so the
   *  console and the backend cannot hold different thresholds. */
  should_fall_back: boolean;
};

type GateState = {
  /** Set while the "no AI helper" question is up. */
  asking: boolean;
  /** Set while the full connection panel is up — also how the home page's
   *  "Connect a Model" button opens it, so there is one dialog, not two. */
  connecting: boolean;
  /** What the user was trying to do, so the question can name it. */
  intent: string | null;
  ask: (intent: string) => void;
  openConnect: () => void;
  close: () => void;
  /** The limit worth warning about, or null. */
  usage: UsageSnapshot | null;
  setUsage: (u: UsageSnapshot | null) => void;
  /** Which reset time the user has already waved away, so one dismissal covers
   *  the whole window instead of the banner returning on the next AI action. */
  dismissedFor: string | null;
  dismissUsage: () => void;
};

export const useModelGate = create<GateState>((set) => ({
  asking: false,
  connecting: false,
  intent: null,
  ask: (intent) => set({ asking: true, intent }),
  usage: null,
  setUsage: (usage) => set({ usage }),
  dismissedFor: null,
  dismissUsage: () => set((st) => ({ dismissedFor: st.usage?.resets_at ?? null })),
  openConnect: () => set({ asking: false, connecting: true }),
  close: () => {
    // Anyone who just had the panel open may have signed in, installed
    // something, or switched engines — none of which the cached answer knows
    // about. Forgetting it costs one probe and makes the cache self-healing;
    // keeping it would mean a fresh sign-in went unnoticed until restart.
    confirmed.clear();
    set({ asking: false, connecting: false, intent: null });
  },
}));

/**
 * Is there a usable AI helper right now?
 *
 * A local server counts as configured when it has both an address and a model —
 * we deliberately do NOT ping it here, because a local server that is merely
 * asleep is a different problem from never having connected anything, and this
 * gate is about the latter.
 */

export async function aiHelperReady(): Promise<boolean> {
  const { dmProvider, localLlmBaseUrl, localLlmModel } = useSettingsStore.getState();
  if (dmProvider === 'local') {
    return localLlmBaseUrl.trim().length > 0 && localLlmModel.trim().length > 0;
  }
  if (confirmed.has(dmProvider)) return true;
  try {
    // deep:false, always. A deep check on Gemini is a REAL agy spawn, which on
    // a signed-out machine opens Google's page by itself — a gate that pops a
    // browser while asking "do you have a helper?" answers its own question
    // wrongly and rudely.
    const [installed, signedIn] = await invoke<[boolean, boolean]>('engine_auth_state', { engine: dmProvider, deep: false });
    if (!installed) return false;
    if (signedIn) {
      confirmed.add(dmProvider);
      return true;
    }
    // Gemini's quick check cannot DISPROVE a sign-in (that takes the real
    // probe): unconfirmed-but-installed is unknown, and unknown proceeds —
    // same rule as a check that errors. A genuinely signed-out agy fails the
    // turn itself with its own words, which the failover path already reads.
    // Claude and Codex have cheap, definitive checks, so their "no" is real.
    return dmProvider === 'gemini';
  } catch {
    // The check itself failed, which is NOT proof there's no helper — see
    // EngineAccounts. Let the action proceed and fail with its own real error
    // rather than accusing the user of not having set something up.
    //
    // Cached like a success, because the decision is the same — proceed — and
    // an uncached one would re-probe on EVERY turn on exactly the machine whose
    // probe is already broken: the worst possible place to spend five seconds
    // and a Gemini generation over and over to reach the same answer.
    confirmed.add(dmProvider);
    return true;
  }
}

/**
 * Call this before anything that needs a model. `true` means go ahead; `false`
 * means the user has been asked and this action should quietly stop.
 *
 *   if (!(await requireAi('import a module'))) return;
 */
export async function requireAi(intent: string): Promise<boolean> {
  if (await aiHelperReady()) {
    // Fire and forget, deliberately: the answer is only a warning, so nothing
    // should wait on it and nothing should fail because of it. This is the one
    // chokepoint every AI action in the app already passes through, which is
    // why the check lives here instead of in a polling loop — the app finds out
    // exactly when it matters and never otherwise.
    void refreshClaudeUsage();
    return true;
  }
  useModelGate.getState().ask(intent);
  return false;
}

/**
 * Ask how much of the Claude subscription is left.
 *
 * Only meaningful for Claude — a local model has no quota and the other CLIs
 * report theirs nowhere we can read. Cached backend-side for two minutes, so
 * calling this on every AI action costs one ~250ms request per two minutes and
 * NO tokens: it is an account-metadata GET, not a model call.
 *
 * Checks BOTH engine settings. They are separate (see useSettingsStore), so a
 * table running its turns on Gemini while every import, digest and generated
 * backstory still goes to Claude is a normal setup — and reading only
 * `dmProvider` would leave exactly that person unwarned.
 */
export async function refreshClaudeUsage(): Promise<void> {
  const s = useSettingsStore.getState();
  if (s.dmProvider !== 'claude' && s.ingestionProvider !== 'claude') {
    useModelGate.getState().setUsage(null);
    return;
  }
  try {
    const snap = await invoke<UsageSnapshot | null>('claude_usage');
    useModelGate.getState().setUsage(snap);
  } catch {
    // Undocumented endpoint. Losing the warning is acceptable; losing the
    // action that was about to run is not.
  }
}

const LIMIT_LABELS: Record<string, string> = {
  session: 'session limit (5 hours)',
  weekly_all: 'weekly limit',
  weekly_opus: 'weekly Opus limit',
  weekly_sonnet: 'weekly Sonnet limit',
  overage: 'usage credits',
};

/** "resets Tue 10:00" from an ISO string — local time, because a UTC timestamp
 *  is not an answer to "how long do I have". */
function resetPhrase(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? ` · resets ${time}` : ` · resets ${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** The warning strip. Rendered by `<ModelGate />`, so it reaches every page. */
function UsageWarning() {
  const { usage, dismissedFor, dismissUsage } = useModelGate();
  if (!usage?.warn || dismissedFor === usage.resets_at) return null;
  const label = LIMIT_LABELS[usage.kind] ?? usage.kind.replace(/_/g, ' ');
  return (
    <div className="fixed bottom-3 left-1/2 -translate-x-1/2 z-[70] max-w-lg w-[calc(100%-1.5rem)]
                    bg-amber-950/90 border border-amber-600/60 rounded-xl px-4 py-2.5 shadow-lg backdrop-blur-sm
                    flex items-start gap-3">
      <span className="text-amber-300 text-sm leading-none mt-0.5">⚠</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-amber-100">
          Claude is at <span className="font-bold">{Math.round(usage.percent)}%</span> of its {label}
          <span className="text-amber-300/80">{resetPhrase(usage.resets_at)}</span>.
        </p>
        <p className="text-xs text-amber-300/70 mt-0.5">
          If it runs out mid-session, turns switch to your other engine automatically — but that engine
          won&rsquo;t have tonight&rsquo;s conversation, so finish anything important first.
        </p>
      </div>
      <button
        onClick={dismissUsage}
        className="text-amber-400/70 hover:text-amber-100 text-lg leading-none shrink-0"
        aria-label="Dismiss usage warning"
      >
        ×
      </button>
    </div>
  );
}

/** Rendered once, at app level. */
export function ModelGate() {
  const { asking, connecting, intent, openConnect, close } = useModelGate();
  const dmProvider = useSettingsStore((s) => s.dmProvider);

  return (
    <>
      <UsageWarning />

      <Dialog open={asking} onClose={close} title="No AI helper connected">
        <p className="text-sm text-slate-300">
          {intent ? <>Tavern Sheet needs an AI helper to {intent}.</> : <>Tavern Sheet needs an AI helper for this.</>}
        </p>
        <p className="text-xs text-slate-500 mt-2">
          It runs on a subscription you already have — Claude, ChatGPT or a Google account — or on a model you host
          yourself, which is free. Nothing is billed per message and there&rsquo;s no API key to paste.
        </p>
        {dmProvider !== 'local' && (
          <p className="text-xs text-slate-500 mt-2">
            Your selected engine is <span className="text-slate-300">{dmProvider}</span>, so it may just need signing in.
          </p>
        )}
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" onClick={close}>Not now</Button>
          <Button onClick={openConnect}>Connect one</Button>
        </div>
      </Dialog>

      <Dialog open={connecting} onClose={close} title="Connect a Model">
        <p className="text-xs text-slate-400 mb-3">
          Global for this device — switchable any time, including mid-campaign. A local model needs its own reliability
          tradeoffs in mind: HP/condition changes are still applied automatically, but skipped or clamped entries show up
          as a warning under the transcript instead of silently vanishing.
        </p>
        <ModelConnectionSettings />
        <div className="flex justify-end mt-4">
          <Button onClick={close}>Done</Button>
        </div>
      </Dialog>
    </>
  );
}
