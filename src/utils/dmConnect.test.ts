import { describe, it, expect, vi, beforeEach } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: fetchMock }));

import { sendCharacterToDM, sendTalkToDM, fetchNarrationSince, DmPinError, pinRejectionMessage } from './dmConnect';
import { useSettingsStore } from '../store/useSettingsStore';
import type { Character } from '../types';

/** The shape party_listener.rs's write_response produces, as the HTTP plugin hands it back. */
function reply(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// The listener's literal bodies (party_listener.rs), so these tests break if the
// client's reading of them drifts, not just if the client's own constants do.
const PIN_BODY = { ok: false, error: "Wrong or missing table PIN — ask the DM for tonight's PIN." };
const CONSOLE_AWAY_BODY = {
  ok: false,
  error: 'The DM has the console closed right now — nothing was received. Ask them to open the DM Console.',
};

const character = { id: 'c1', name: 'Ellara' } as Character;

describe('dmConnect: telling a stale PIN apart from everything else', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    useSettingsStore.getState().setDmPin('');
  });

  it('a 401 on Send to DM is a DmPinError, so the sheet can offer the PIN field', async () => {
    fetchMock.mockResolvedValue(reply(401, PIN_BODY));
    await expect(sendCharacterToDM(character, '192.168.1.50')).rejects.toBeInstanceOf(DmPinError);
  });

  it('a 401 stays a DmPinError on routes that read the body, keeping the DM\'s words', async () => {
    fetchMock.mockResolvedValue(reply(401, PIN_BODY));
    const err = await sendTalkToDM('hello', 'Ellara', '192.168.1.50').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DmPinError);
    expect((err as Error).message).toBe(PIN_BODY.error);
  });

  it('a 401 is a DmPinError on the status-only routes too', async () => {
    fetchMock.mockResolvedValue(reply(401, null));
    await expect(fetchNarrationSince(0, '192.168.1.50')).rejects.toBeInstanceOf(DmPinError);
  });

  it('Send to DM reports "console closed" in the DM\'s words, not as a status code or a PIN problem', async () => {
    fetchMock.mockResolvedValue(reply(409, CONSOLE_AWAY_BODY));
    const err = await sendCharacterToDM(character, '192.168.1.50').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(DmPinError);
    expect((err as Error).message).toBe(CONSOLE_AWAY_BODY.error);
  });

  it('an unreachable DM is not a PIN problem', async () => {
    fetchMock.mockRejectedValue(new Error('error sending request'));
    const err = await sendCharacterToDM(character, '192.168.1.50').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(DmPinError);
  });

  it('a retry right after saving a new PIN sends the new PIN', async () => {
    // What makes the dialog's "Save & retry" work: the header is read from the
    // store per request, not captured when the button mounted.
    fetchMock.mockResolvedValue(reply(200, { ok: true }));
    useSettingsStore.getState().setDmPin('oldpin');
    await sendCharacterToDM(character, '192.168.1.50');
    useSettingsStore.getState().setDmPin(' k7m2qx ');
    await sendCharacterToDM(character, '192.168.1.50');
    const pins = fetchMock.mock.calls.map(([, init]) => (init as { headers: Record<string, string> }).headers['X-Tavern-Pin']);
    expect(pins).toEqual(['OLDPIN', 'K7M2QX']);
  });

  it('names the PIN that was refused, or says one is needed when none is saved', () => {
    expect(pinRejectionMessage()).toMatch(/needs a PIN/);
    useSettingsStore.getState().setDmPin('abc123');
    expect(pinRejectionMessage()).toMatch(/didn't accept the PIN ABC123/);
  });
});
