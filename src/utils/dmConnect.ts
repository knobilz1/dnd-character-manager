/**
 * dmConnect.ts — push a character to the DM's Tavern Sheet (DM Console) over
 * the LAN. The DM's app runs a listener built into the Rust backend
 * (src-tauri/src/party_listener.rs, started when the DM opens /dm) on :7777,
 * accepting the same export envelope used by Export/Import.
 *
 * Uses the Tauri HTTP plugin (not the webview fetch) so the request isn't bound
 * by the webview origin/CSP. The LAN endpoint is allow-listed in
 * src-tauri/capabilities/default.json (any LAN host, port 7777).
 *
 * Every route except the `GET /` reachability probe carries the table PIN the
 * DM reads out, in the `X-Tavern-Pin` header — see dmHeaders below and
 * party_listener.rs's `session_pin`.
 */
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { useSettingsStore } from '../store/useSettingsStore';
import type { Character } from '../types';
import { parseDmSheetUpdates, type DmSheetUpdate, type DmSyncCursor } from './dmSheetUpdates';

export const DM_DEFAULT_PORT = 7777;

/** Headers for every request except the reachability probe: whatever the call
 *  itself needs, plus tonight's table PIN (party_listener.rs's `session_pin`).
 *
 *  Read from the store at call time rather than threaded through all ten
 *  function signatures — the polling hooks are long-lived, and a PIN captured
 *  when a hook mounted would keep 401ing after the player fixed a typo. */
function dmHeaders(extra?: Record<string, string>): Record<string, string> {
  const pin = useSettingsStore.getState().dmPin.trim();
  return { ...extra, ...(pin ? { 'X-Tavern-Pin': pin } : {}) };
}

/** The listener's 401, as its own type so a caller can tell it apart.
 *
 *  party_listener.rs answers 401 for exactly one reason, a wrong or missing
 *  table PIN, and that PIN rotates every time the DM restarts their app. So it's
 *  the failure a returning player hits first. As a plain Error it read the same
 *  as "DM unreachable": the sheet's Send to DM button said "Couldn't reach the
 *  DM", and the only fix was Home → Settings → back to the sheet → send again.
 *  Typed, the button can put the PIN field in front of the player right where
 *  the send failed (see DmConnectionDialog). */
export class DmPinError extends Error {
  constructor(message = "Wrong or missing table PIN — ask the DM for tonight's PIN.") {
    super(message);
    this.name = 'DmPinError';
  }
}

/** What to tell a player whose request came back as a DmPinError. "Never entered
 *  one" and "the saved one is stale" are different fixes (go find it, versus ask
 *  for tonight's), so name the PIN that was sent when there is one. Reads the
 *  store the same way dmHeaders does, so it describes the PIN actually sent. */
export function pinRejectionMessage(): string {
  const pin = useSettingsStore.getState().dmPin.trim();
  return pin
    ? `The DM didn't accept the PIN ${pin}. It changes every time the DM restarts their app, so ask them for tonight's.`
    : "The DM's table needs a PIN. Ask the DM for tonight's; it's shown on their DM Console.";
}

/** A failed response as an error the player can act on. Every 401 from the DM
 *  listener means the PIN, and "DM responded 401" tells them nothing useful. */
function dmError(status: number): Error {
  return status === 401 ? new DmPinError() : new Error(`DM responded ${status}`);
}

/** Prefer the DM's own words to a bare status code.
 *
 *  Every refusal this listener sends carries `{"ok":false,"error":"…"}` written for a
 *  player to read — "Ellara is the table controller right now", "The DM has the console
 *  closed". Throwing on the status alone turned all of them into "DM responded 409",
 *  which tells the player nothing and made those messages dead code (found 2026-08-15;
 *  sendTablePhoto was the one path that did this correctly). */
async function dmFailure(res: { status: number; json: () => Promise<unknown> }): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  // A 401 keeps its type even when it carries words, or the routes that read the
  // body would lose the "this is the PIN" signal the others keep.
  if (res.status === 401) return new DmPinError(body?.error || undefined);
  return body?.error ? new Error(body.error) : dmError(res.status);
}

/** Normalize a user-entered address into a bare base URL (no trailing path).
 *  Accepts "192.168.1.5", "192.168.1.5:7777", or "http://host:7777". */
export function dmBaseUrl(ip: string): string {
  let host = ip.trim();
  if (!host) throw new Error('No DM address set.');
  if (/^https?:\/\//i.test(host)) return host.replace(/\/+$/, '');
  if (!/:\d+$/.test(host)) host = `${host}:${DM_DEFAULT_PORT}`;
  return `http://${host}`;
}

/** Normalize a user-entered address into the full character-POST URL. */
export function dmUrl(ip: string): string {
  return `${dmBaseUrl(ip)}/character`;
}

/** Quick reachability check — true if a DM Console listener answers at this
 *  address. Used to decide whether to show the "Talk to DM" button. */
export async function pingDM(ip: string): Promise<boolean> {
  if (!ip.trim()) return false;
  try {
    const res = await tauriFetch(`${dmBaseUrl(ip)}/`, { method: 'GET', connectTimeout: 2000 });
    return res.ok;
  } catch {
    return false;
  }
}

/** Push one spoken line to the DM, tagged with which character said it — lets
 *  a player talk to the DM from their own character sheet without ever
 *  opening the DM Console themselves. The request blocks (server-side, see
 *  party_listener.rs's `/talk` handler) until the DM Console actually
 *  processes this line, so the resolved value is the DM's real reply text —
 *  not just a delivery ack — letting the caller show what was said instead
 *  of a bare "sent" confirmation. `null` means the DM Console never got
 *  around to it within the server's own timeout window; the caller should
 *  fall back to a generic "sent" message in that case. */
export async function sendTalkToDM(text: string, characterName: string, ip: string): Promise<string | null> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/talk`, {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: characterName, text }),
    connectTimeout: 5000,
  });
  if (!res.ok) throw await dmFailure(res);
  const data = (await res.json().catch(() => null)) as { reply?: string | null } | null;
  return data?.reply ?? null;
}

/** Silences the DM's speech from ANY player's own sheet — no claim, no
 *  holder, no DM-side setting to enable first (unlike the table controller's
 *  own "stop" button, which is one player's claimed role and off by
 *  default). Fire-and-forget: unlike sendTalkToDM there is no reply to wait
 *  on, just "did the DM Console hear this at all", so a failure is worth
 *  logging but never worth showing the player a whole error dialog over —
 *  the worst case is the DM keeps talking a little longer, exactly like
 *  before this button existed. */
export async function sendInterruptToDM(characterName: string, ip: string): Promise<void> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/interrupt`, {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: characterName }),
    connectTimeout: 5000,
  });
  if (!res.ok) throw await dmFailure(res);
}

/** POST one character to the DM bot. Throws on failure.
 *
 *  Deliberately does NOT ship the snapshot history any more: the listener only ever read
 *  `character` and dropped the rest, so every HP tick was re-uploading up to 30 full copies
 *  of the sheet — each with its data-URL portrait, around 2MB — to be thrown away, on a
 *  2-second debounce, over game-night WiFi. If the console ever wants history, it should
 *  ask for it once rather than ride along on every edit. */
export async function sendCharacterToDM(character: Character, ip: string): Promise<void> {
  const payload = { tavernSheet: true, version: 1, character };
  const res = await tauriFetch(dmUrl(ip), {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    connectTimeout: 5000,
  });
  // dmFailure, not dmError: this route answers 409 with "The DM has the console
  // closed right now…" when the DM is off the console page, which the bare status
  // turned into "DM responded 409" on the very button players press most.
  if (!res.ok) throw await dmFailure(res);
}

/** One line of narration the DM has spoken, as broadcast to every connected
 *  player device — mirrors party_listener.rs's NarrationEntry. */
export interface NarrationEntry {
  seq: number;
  text: string;
}

/** Polls for narration lines newer than `since` (0 = everything currently
 *  buffered on the DM's machine — see party_listener.rs's NARRATION_LOG_CAPACITY
 *  for how far back that reaches). Lets every player device follow what the
 *  DM said, not just whoever's own /talk request happened to carry a reply
 *  back — see useDmNarrationFeed, the caller. Throws the same way pingDM's
 *  underlying fetch would on an unreachable DM; callers should treat that as
 *  "try again next poll," not a fatal error. */
export async function fetchNarrationSince(
  since: number,
  ip: string,
  who?: string,
  /** Where the open sheet is in the DM's changes to it (Character.dmSync), so only
   *  what it hasn't taken comes back. See dmSheetUpdates.ts. */
  sheetCursor?: DmSyncCursor,
): Promise<{ entries: NarrationEntry[]; latest: number; proxyFor: string[]; yourSheetUpdatedAt: number | null; yourSheetUpdates: DmSheetUpdate[] }> {
  // `who` turns a poll this device was making anyway into presence for the
  // DM's roll call — there's no separate heartbeat and no announce. It also
  // brings back `proxyFor`: the absent characters this device has been asked
  // to run tonight. Both are additive; an older DM build just ignores the
  // parameter and returns no proxyFor.
  const cursor = sheetCursor ? `&sheetEpoch=${encodeURIComponent(sheetCursor.epoch)}&sheetSince=${sheetCursor.seq}` : '';
  const suffix = who?.trim() ? `&who=${encodeURIComponent(who.trim())}${cursor}` : '';
  const res = await tauriFetch(`${dmBaseUrl(ip)}/narration?since=${since}${suffix}`, { method: 'GET', headers: dmHeaders(), connectTimeout: 5000 });
  if (!res.ok) throw dmError(res.status);
  const j = (await res.json()) as {
    entries?: NarrationEntry[]; latest?: number; proxyFor?: string[]; yourSheetUpdatedAt?: number | null; yourSheetUpdates?: unknown;
  };
  return {
    entries: j.entries ?? [],
    latest: j.latest ?? since,
    proxyFor: j.proxyFor ?? [],
    yourSheetUpdatedAt: j.yourSheetUpdatedAt ?? null,
    // An older DM build sends none; a malformed one is dropped, never half-applied.
    yourSheetUpdates: parseDmSheetUpdates(j.yourSheetUpdates),
  };
}

/** Pull one character's full sheet from the DM.
 *
 *  The only route in this app that sends a character DM → player. Used when a
 *  player is running an absent friend's character for the evening, and by the
 *  owner's own "Pull latest from DM" button afterwards to collect what happened
 *  to it while they were away.
 *
 *  Returns null when the DM isn't sharing that character (404) — which is the
 *  normal answer, not an error: the DM only ever shares sheets it deliberately
 *  lent out, and it stops sharing them at End Session. */
export async function fetchSharedCharacter(name: string, ip: string): Promise<Character | null> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/character?name=${encodeURIComponent(name)}`, {
    method: 'GET',
    headers: dmHeaders(),
    connectTimeout: 10000, // a full sheet carries a data-URL portrait
  });
  if (res.status === 404) return null;
  if (!res.ok) throw dmError(res.status);
  const j = (await res.json()) as { character?: Character } | null;
  return j?.character ?? null;
}

/** One floor of the map the DM is sharing — a name and its already-rendered
 *  PNG (data URL). Only floors the DM has revealed are ever sent. */
export interface BroadcastFloor {
  name: string;
  png: string;
}

/** The battle map the DM is currently sharing with the table — mirrors
 *  party_listener.rs's set_broadcast_map payload. */
export interface BroadcastMap {
  name: string;
  floors: BroadcastFloor[];
}

/** Polls the DM's currently-shared map (multi-story Phase 5). `since` is the
 *  last version this device saw; the DM only re-sends the (image-heavy)
 *  payload when its version has advanced, so an unchanged map costs one tiny
 *  `{version}` response per poll. When the version advanced, `map` is present:
 *  the shared map, or `null` if the DM stopped sharing (blank the view). When
 *  it hasn't, `map` is absent. Throws on an unreachable DM, same as
 *  fetchNarrationSince — callers treat that as "try again next poll." */
export async function fetchBroadcastMap(since: number, ip: string): Promise<{ version: number; map?: BroadcastMap | null }> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/map?since=${since}`, { method: 'GET', headers: dmHeaders(), connectTimeout: 5000 });
  if (!res.ok) throw dmError(res.status);
  return (await res.json()) as { version: number; map?: BroadcastMap | null };
}

/** The live turn order as the DM has published it FOR PLAYERS — already masked, so the enemy side
 *  is absent in round 1 (see dmActions.ts's maskInitiativeForPlayers). `initiative: null` on a new
 *  version means combat ended: clear the order and the initiative rolled for it. */
export interface BroadcastInitiative {
  order: string[];
  round?: number;
  active?: string;
  /** How many combatants were withheld — lets the UI say "+2 unknown" without naming them. */
  hiddenCount: number;
}

export async function fetchBroadcastInitiative(
  since: number,
  ip: string,
): Promise<{ version: number; initiative?: BroadcastInitiative | null }> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/initiative?since=${since}`, { method: 'GET', headers: dmHeaders(), connectTimeout: 5000 });
  if (!res.ok) throw dmError(res.status);
  return (await res.json()) as { version: number; initiative?: BroadcastInitiative | null };
}

/** Who currently holds the "table camera" role (null if free), plus the DM's
 *  photo-request counter. Players PULL from the DM, so this counter is how a
 *  "the DM asked for a photo" request reaches the holder: when `requestSeq`
 *  advances past the last one this device served, it takes the photo itself.
 *  See party_listener.rs — exactly one player at a time may send table photos.
 *
 *  `enabled` is the DM's board-photo setting, riding along on this poll because
 *  it's the only channel that reaches a player's device — see set_table_photos.
 *  False means hide the camera control entirely. */
export async function fetchTableCameraState(
  ip: string,
): Promise<{ holder: string | null; requestSeq: number; enabled: boolean }> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/camera`, { method: 'GET', headers: dmHeaders(), connectTimeout: 5000 });
  if (!res.ok) throw dmError(res.status);
  const j = (await res.json()) as { holder?: string | null; requestSeq?: number; enabled?: boolean };
  return { holder: j.holder ?? null, requestSeq: j.requestSeq ?? 0, enabled: !!j.enabled };
}

/** Who currently holds the "table controller" role, and whether the DM allows
 *  one at all. Same pull-only channel as the camera: `enabled` false means hide
 *  the control entirely. */
/** The DM's roll call, as mirrored for the controller's screen. */
export interface RollCallView {
  taken: boolean;
  members: { name: string; here: boolean; mode: string | null }[];
}

export async function fetchTableControllerState(
  ip: string,
): Promise<{ holder: string | null; enabled: boolean; rollCall: RollCallView | null; online: string[] }> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/control`, { method: 'GET', headers: dmHeaders(), connectTimeout: 5000 });
  if (!res.ok) throw dmError(res.status);
  const j = (await res.json()) as { holder?: string | null; enabled?: boolean; rollCall?: RollCallView | null; online?: string[] };
  return { holder: j.holder ?? null, enabled: !!j.enabled, rollCall: j.rollCall ?? null, online: j.online ?? [] };
}

/** Claim (or with `release`, hand back) the table controller. Mirrors
 *  claimTableCamera — same policy, same no-stealing refusal. */
export async function claimTableController(
  name: string, ip: string, release = false,
): Promise<{ granted: boolean; holder: string | null; error: string | null }> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/control-claim`, {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name, release }),
    connectTimeout: 5000,
  });
  if (!res.ok) throw dmError(res.status);
  const j = (await res.json()) as { granted?: boolean; holder?: string | null; error?: string | null };
  return { granted: !!j.granted, holder: j.holder ?? null, error: j.error ?? null };
}

/** One remote button press. The listener only obeys the current holder and only
 *  for its fixed allowlist (see party_listener.rs CONTROL_ACTIONS). */
export type TableControlAction =
  | 'stop' | 'recap' | 'end_battle' | 'replay'
  | 'roll_call_mark' | 'roll_call_all_here' | 'roll_call_done';

export async function sendTableControl(
  name: string, action: TableControlAction, ip: string,
  extra?: { member?: string; here?: boolean },
): Promise<void> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/control`, {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name, action, ...extra }),
    connectTimeout: 5000,
  });
  if (!res.ok) throw await dmFailure(res);
  const j = (await res.json()) as { ok?: boolean; error?: string | null };
  if (!j.ok) throw new Error(j.error ?? "The DM's console refused the button press.");
}

/** Claim (or with `release`, hand back) the table camera. `granted` is false
 *  when someone else already holds it — the caller shows who rather than
 *  silently stealing it. */
export async function claimTableCamera(
  name: string, ip: string, release = false,
): Promise<{ granted: boolean; holder: string | null; error: string | null }> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/camera-claim`, {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name, release }),
    connectTimeout: 5000,
  });
  if (!res.ok) throw dmError(res.status);
  const j = (await res.json()) as { granted?: boolean; holder?: string | null; error?: string | null };
  return { granted: !!j.granted, holder: j.holder ?? null, error: j.error ?? null };
}

/** Push one photo of the physical table to the DM. Rejected (409) unless this
 *  player currently holds the camera. The DM never applies it blind — it runs
 *  the board read and shows the DM a confirm panel. */
export async function sendTablePhoto(name: string, photo: string, ip: string): Promise<void> {
  const res = await tauriFetch(`${dmBaseUrl(ip)}/table-photo`, {
    method: 'POST',
    headers: dmHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name, photo }),
    connectTimeout: 15000, // a photo is a far bigger body than a line of talk
  });
  if (!res.ok) throw await dmFailure(res);
}

/** Send several characters; returns counts (and which ids actually succeeded,
 *  so callers can mark those characters as DM-synced) for partial success. */
export async function sendAllToDM(
  characters: Character[],
  ip: string,
): Promise<{ ok: number; okIds: string[]; failed: string[] }> {
  let ok = 0;
  const okIds: string[] = [];
  const failed: string[] = [];
  for (const c of characters) {
    try { await sendCharacterToDM(c, ip); ok++; okIds.push(c.id); }
    catch { failed.push(c.name || 'Unnamed'); }
  }
  return { ok, okIds, failed };
}
