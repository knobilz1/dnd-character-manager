import { describe, it, expect } from 'vitest';
import {
  chunkLength,
  chunkText,
  lookaheadBudget,
  queueStartsWith,
  linesHeardSoFar,
  sameVoice,
  FIRST_CHUNK_CHARS,
  MAX_CHUNK_CHARS,
  type QueuedLine,
} from './speechChunks';

const narr = (text: string): QueuedLine => ({ text });
const carrow = (text: string): QueuedLine => ({ text, voiceId: 'male-gb-2' });

describe('speechChunks: grouping one speaker\'s sentences into one synthesis call', () => {
  it('groups consecutive sentences of the same speaker and stops at a speaker change', () => {
    const queue = [carrow('"You should not have come.'), carrow('The gate is barred."'), narr('He rises from the pews.'), carrow('"Leave."')];
    expect(chunkLength(queue, MAX_CHUNK_CHARS)).toBe(2);
    expect(chunkText(queue.slice(0, 2))).toBe('"You should not have come. The gate is barred."');
  });

  it('never mixes pitch or pace inside one call, since both are per-call settings', () => {
    expect(chunkLength([{ text: 'a.', pitch: 'small' }, { text: 'b.' }], MAX_CHUNK_CHARS)).toBe(1);
    expect(chunkLength([{ text: 'a.', speed: 1.3 }, { text: 'b.' }], MAX_CHUNK_CHARS)).toBe(1);
  });

  it('treats a blank voice id as the narrator default, like tts.rs does', () => {
    expect(sameVoice({ text: 'a', voiceId: '' }, { text: 'b' })).toBe(true);
    expect(sameVoice({ text: 'a', voiceId: ' ' }, { text: 'b', voiceId: undefined })).toBe(true);
  });

  it('keeps a reply\'s opening sentence on its own so the first words are not delayed', () => {
    const queue = [
      narr('The door groans open onto a long hall, thick with dust.'),
      narr('Candles gutter in their sconces, though no one has lit them in years.'),
    ];
    expect(chunkLength(queue, FIRST_CHUNK_CHARS)).toBe(1);
  });

  it('still groups very short opening lines, which F5 would otherwise drag out', () => {
    const queue = [narr('Run.'), narr('Now.'), narr('Before the bells stop ringing.'), narr('The square empties around you as the last toll fades.')];
    expect(chunkLength(queue, FIRST_CHUNK_CHARS)).toBe(3);
  });

  it('always takes the first line even when it alone is over budget', () => {
    expect(chunkLength([narr('x'.repeat(500)), narr('y.')], FIRST_CHUNK_CHARS)).toBe(1);
    expect(chunkLength([], FIRST_CHUNK_CHARS)).toBe(0);
  });

  it('lets the lookahead grow to three times what is playing, capped', () => {
    expect(lookaheadBudget([narr('x'.repeat(40))])).toBe(120);
    expect(lookaheadBudget([narr('x'.repeat(30)), narr('y'.repeat(20))])).toBe(153);
    expect(lookaheadBudget([narr('x'.repeat(150))])).toBe(MAX_CHUNK_CHARS);
  });

  it('groups the rest of an ordinary three-sentence narration behind its opening line', () => {
    // The measured narration (speechChunks.ts module comment): 55/69/45
    // characters. The opening goes alone for a fast start; the other two must
    // then go together, or the grouping never happens in ordinary play.
    const queue = [
      narr('The door groans open onto a long hall, thick with dust.'),
      narr('Candles gutter in their sconces, though no one has lit them in years.'),
      narr('At the far end, something shifts in the dark.'),
    ];
    const first = chunkLength(queue, FIRST_CHUNK_CHARS);
    expect(first).toBe(1);
    const rest = queue.slice(first);
    expect(chunkLength(rest, lookaheadBudget(queue.slice(0, first)))).toBe(2);
  });

  it('only reuses prepared audio while the queue still starts with those exact lines', () => {
    const a = narr('One.');
    const b = narr('Two.');
    const queue = [a, b, narr('Three.')];
    expect(queueStartsWith(queue, [a, b])).toBe(true);
    // Same text, different objects: a replay re-enqueues fresh lines.
    expect(queueStartsWith([narr('One.'), narr('Two.')], [a, b])).toBe(false);
    expect(queueStartsWith([b], [a, b])).toBe(false);
    expect(queueStartsWith(queue, [])).toBe(false);
  });
});

describe('speechChunks: what a barge-in tells the DM was heard', () => {
  const lines = ['First sentence here.', 'Second one.', 'And the third sentence.'];

  it('credits only the sentences playback had fully got past', () => {
    const total = lines.join('').length;
    expect(linesHeardSoFar(lines, 0)).toEqual([]);
    expect(linesHeardSoFar(lines, (lines[0].length - 1) / total)).toEqual([]);
    expect(linesHeardSoFar(lines, lines[0].length / total)).toEqual([lines[0]]);
    expect(linesHeardSoFar(lines, 0.99)).toEqual([lines[0], lines[1]]);
    expect(linesHeardSoFar(lines, 1)).toEqual(lines);
  });

  it('is empty when nothing was playing or the position is unknown', () => {
    expect(linesHeardSoFar([], 0.5)).toEqual([]);
    expect(linesHeardSoFar(lines, Number.NaN)).toEqual([]);
  });
});
