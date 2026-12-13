/** Grouping queued DM sentences into synthesis calls.
 *
 *  The DM console used to synthesize and play every sentence on its own: one
 *  Kokoro/F5 call, one <audio> element, a fixed 260ms beat, next sentence. Each
 *  call knows nothing about its neighbours, so a three-sentence speech came out
 *  as three separately-intoned lines with identical gaps between them, and
 *  under F5 every sentence re-rolled the voice's pace and energy. Voicing a
 *  speaker's consecutive sentences in ONE call lets the engine phrase them as
 *  one passage and choose its own pauses.
 *
 *  Measured 2026-12-13 against the app's own Kokoro (kokoro-onnx 0.4.7,
 *  kokoro-v1.0.fp16, default pace): one call over three sentences paused
 *  470-630ms at the sentence ends, where today's per-sentence playback gives a
 *  uniform 360-420ms (clip edges + the 260ms beat) — so this does not make
 *  narration feel rushed. Synthesis took ~0.22-0.25s per second of audio, which
 *  is what makes LOOKAHEAD_GROWTH safe (see there).
 *
 *  F5 had a second, worse problem with one call per sentence: f5-tts 1.1.21
 *  (utils_infer.py, `_infer_basic`) speaks any text under 10 bytes at speed
 *  0.3, so a lone "No." or "Run." came out dragged to three times its length.
 *  Grouped with its neighbours it is just part of a longer line.
 *
 *  Pure on purpose: DMConsolePage's drain loop owns the queue, the playback
 *  and the barge-in handling; this file only decides what goes together. */

/** One queued line, as DMConsolePage's sentence queue stores it. */
export type QueuedLine = { text: string; voiceId?: string; pitch?: string; speed?: number };

/** Upper bound on one synthesis call's text. Sized to F5, the stricter engine:
 *  F5 splits a request into batches of roughly
 *  ref_chars / ref_seconds * (22 - ref_seconds) * speed characters and
 *  cross-fades them, which for the bundled ~8s, 126-character reference clips at
 *  the default pace is about 190 characters. Staying near that keeps a chunk in
 *  one F5 pass instead of re-introducing the very seam this file removes.
 *  Kokoro's own limit (510 phonemes per pass) is well above it. It also bounds
 *  how much a barge-in can cut off mid-chunk. */
export const MAX_CHUNK_CHARS = 200;

/** How much more text the lookahead may take on than what is playing right
 *  now. The next chunk is synthesized WHILE the current one plays, and
 *  synthesis time scales with text length just as playback time does. At the
 *  measured ~0.22-0.25s of Kokoro synthesis per second of audio (and F5's ~0.3
 *  warm on a GPU — tts.rs's F5_SYNTH_TIMEOUT_SECS note), three times the
 *  playing text is ready in roughly 65-90% of the playing time plus the
 *  260ms beat. Two was tried first and was too timid to matter: the measured
 *  three-sentence narration (55/69/45 characters) never grouped at all. A
 *  machine slower than that pays a short extra pause before the next chunk —
 *  the same thing that already happens whenever synthesis falls behind. */
export const LOOKAHEAD_GROWTH = 3;

/** Budget for a chunk synthesized while NOTHING is playing — the start of a
 *  reply, or after the queue ran dry. Every character here is waited for in
 *  silence, so it is small: a typical sentence (60-80 characters) goes alone,
 *  exactly as before, but a run of short opening lines ("Run. Now. Before the
 *  bells stop ringing.") goes together, which is what keeps F5 from dragging
 *  each fragment out (see the module comment). */
export const FIRST_CHUNK_CHARS = 60;

function textLength(lines: readonly QueuedLine[]): number {
  return lines.reduce((n, l, i) => n + l.text.trim().length + (i > 0 ? 1 : 0), 0);
}

/** Same voice in every respect the synthesis call takes. A blank voice id and
 *  an absent one both mean "narrator default" (tts.rs's resolve_voice_id), so
 *  they group together. */
export function sameVoice(a: QueuedLine, b: QueuedLine): boolean {
  return (a.voiceId?.trim() || '') === (b.voiceId?.trim() || '') && (a.pitch || '') === (b.pitch || '') && a.speed === b.speed;
}

/** How many characters the lookahead may group, given the lines now playing. */
export function lookaheadBudget(playing: readonly QueuedLine[]): number {
  return Math.min(MAX_CHUNK_CHARS, LOOKAHEAD_GROWTH * textLength(playing));
}

/** How many lines from the front of `queue` to voice in one call: the first
 *  line always (so a long sentence is never starved), then following lines
 *  while the voice stays the same and the text fits `budgetChars`. Stops at
 *  the first voice change — a chunk never mixes speakers. */
export function chunkLength(queue: readonly QueuedLine[], budgetChars: number): number {
  if (queue.length === 0) return 0;
  let n = 1;
  let chars = queue[0].text.trim().length;
  while (n < queue.length && sameVoice(queue[0], queue[n])) {
    const next = chars + 1 + queue[n].text.trim().length;
    if (next > budgetChars) break;
    chars = next;
    n++;
  }
  return n;
}

/** The text one call speaks for `lines`. */
export function chunkText(lines: readonly QueuedLine[]): string {
  return lines.map((l) => l.text.trim()).filter(Boolean).join(' ');
}

/** Whether `queue` still begins with exactly these line objects. A stop or a
 *  replay replaces the queue array, so audio prepared for lines that are no
 *  longer at the front belongs to text nobody is about to hear. */
export function queueStartsWith(queue: readonly QueuedLine[], lines: readonly QueuedLine[]): boolean {
  return lines.length > 0 && lines.length <= queue.length && lines.every((l, i) => queue[i] === l);
}

/** The lines of a chunk the table has fully heard when playback stopped
 *  `fractionPlayed` (0..1) of the way through. Position is estimated by
 *  character share — a line counts only once playback is past its end, so a
 *  barge-in never claims the DM said something it was cut off before. */
export function linesHeardSoFar(lines: readonly string[], fractionPlayed: number): string[] {
  const total = lines.reduce((n, l) => n + l.length, 0);
  if (total === 0 || !(fractionPlayed > 0)) return [];
  const heard: string[] = [];
  let end = 0;
  for (const line of lines) {
    end += line.length;
    if (end / total > fractionPlayed) break;
    heard.push(line);
  }
  return heard;
}
