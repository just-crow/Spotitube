// CTC forced alignment over MMS_FA emission frames, shared by the desktop worker.
// Frames are 20 ms apart (50 fps); each frame is a 28-wide log-probability row whose
// column 0 is the CTC blank. align() is a Viterbi search over the token state machine
// that also records, via backtracking, which frames each token occupies.

export const FRAME_RATE = 50;

/**
 * Align a token sequence against emission frames. Returns per-token spans
 * [{ start, end, score }] in frame coordinates, or undefined when no complete
 * path exists (or the search would exhaust memory).
 */
export function align(frames, tokens) {
  const count = tokens.length * 2 + 1;
  if (!tokens.length || !frames.length || frames.length * count > 80_000_000) return;
  const stride = Math.ceil(count / 4);
  const choices = new Uint8Array(frames.length * stride);
  let previous = new Float32Array(count).fill(-Infinity);
  let current = previous.slice();
  previous[0] = 0;
  frames.forEach((frame, index) => {
    for (let i = 0; i < count; i++) {
      const token = tokens[i >> 1];
      let step = 0, best = previous[i];
      if (previous[i - 1] > best) { step = 1; best = previous[i - 1]; }
      if (i > 1 && i % 2 && token !== tokens[(i >> 1) - 1] && previous[i - 2] > best) {
        step = 2; best = previous[i - 2];
      }
      current[i] = best + frame[i % 2 ? token : 0];
      choices[index * stride + (i >> 2)] |= step << ((i % 4) * 2);
    }
    [previous, current] = [current, previous];
  });
  let state = previous[count - 1] >= previous[count - 2] ? count - 1 : count - 2;
  if (!Number.isFinite(previous[state])) return;
  const spans = tokens.map(() => ({ start: 0, end: 0, score: 0 }));
  for (let i = frames.length - 1; i >= 0; i--) {
    if (state % 2) {
      const span = spans[state >> 1];
      span.start = i;
      span.end ||= i + 1;
      span.score += frames[i][tokens[state >> 1]];
    }
    state -= (choices[i * stride + (state >> 2)] >> ((state % 4) * 2)) & 3;
  }
  return spans;
}

/** Mean per-frame log probability across the whole span set. */
export function confident(spans) {
  return Boolean(spans?.length) && spans.reduce((sum, span) =>
    sum + span.score / (span.end - span.start), 0) / spans.length >= -4;
}

/**
 * Rough line start times for lyrics without timestamps: distribute the recording
 * duration proportionally to each line's token count. Monotonic by construction.
 */
export function estimateLineTimes(lines, groups, durationSeconds) {
  const counts = groups.map(group => group.flat().length);
  const total = counts.reduce((a, b) => a + b, 0);
  const seconds = Math.max(durationSeconds || 0, 0);
  const times = [];
  let cumulative = 0;
  for (let index = 0; index < lines.length; index++) {
    times.push(total ? cumulative / total * seconds : 0);
    cumulative += counts[index] || 0;
  }
  return times;
}

/**
 * Produce word timings for every line that can be aligned confidently, leaving the
 * other lines intact instead of discarding the song. Lines may start with timestamps
 * (synced lyrics) or without (plain lyrics). Plain lyrics receive a global alignment
 * first; lines it cannot place confidently fall back to estimated times plus a
 * windowed retry.
 */
export function alignLines({ frames, lines, wordsFor, tokensFor, durationSeconds, offset = 0 }) {
  // wordsFor may return Intl.Segmenter parts ({ index, text }) or regex matches
  // (match arrays with [0]); normalize both to { index, text }.
  const entries = lines.map(line => ({
    ...line,
    wordsFound: wordsFor(line.text).map(word => ({ index: word.index, text: word.text ?? word[0] })),
  }));
  const groups = entries.map(line => line.wordsFound.map(word => tokensFor(word.text)));
  const plain = !Number.isFinite(lines[0]?.time);
  // A per-track offset says the vocal really starts `offset` seconds after the written
  // timestamp. Search there, but return timings in lyric coordinates so the player can
  // keep applying the offset itself. Plain lyrics have no anchor, so it does not apply.
  const shift = plain ? 0 : Number(offset) || 0;
  const times = plain
    ? estimateLineTimes(entries, groups, durationSeconds)
    : entries.map(line => line.time + shift);
  // Global pass over plain lyrics; sequential slices of its spans serve each line.
  const all = plain ? align(frames, groups.flat(2)) : undefined;
  let cursor = 0;
  let previousEnd = 0;
  let timedCount = 0;
  const timed = entries.map((entry, index) => {
    const { wordsFound, ...line } = entry;
    if (line.words?.length) { timedCount++; return line; }
    const target = groups[index].flat();
    const estimate = times[index];
    const end = times[index + 1] ?? estimate + 8;
    let spans, from = 0, aligned, best;
    if (plain && all) {
      from = 0;
      spans = all.slice(cursor, cursor += target.length);
      if (!confident(spans) || spans.at(-1).end - spans[0].start > 750) spans = undefined;
    }
    if (!spans && target.length) {
      // Windowed retry around the expected line time. A narrow window cuts the vocal
      // head and still scores "confident", while a wide one can match the neighbouring
      // line's vocals, so every attempt is scored and the best plausible one wins.
      const expected = target.length * 0.12 + 0.8;
      const attempt = (start, stop) => {
        const window = frames.slice(start, Math.max(stop, start + 1));
        const candidate = align(window, target);
        if (!candidate || !confident(candidate)) return;
        // A line stretched far past its expected length has matched a neighbour.
        if ((candidate.at(-1).end - candidate[0].start) / FRAME_RATE > expected * 1.7 + 0.8) return;
        const score = candidate.reduce((sum, span) =>
          sum + span.score / (span.end - span.start), 0) / candidate.length;
        if (!best || score > best.score) best = { spans: candidate, from: start, score };
      };
      // Never search before the previous line's vocals ended: that is where a line
      // without enough padding would otherwise anchor on the previous line's tail.
      for (const pad of [0.25, 1.5, 3]) {
        attempt(Math.max(previousEnd, Math.max(0, Math.floor((estimate - pad) * FRAME_RATE))),
          Math.floor(Math.min(end, estimate + expected + pad) * FRAME_RATE));
      }
      // A tighter window still fits the line when the widest one reached a neighbour.
      attempt(Math.max(previousEnd, Math.max(0, Math.floor((estimate - 3) * FRAME_RATE))),
        Math.floor(Math.min(end, estimate + expected + 0.5) * FRAME_RATE));
      if (best) ({ spans, from } = best);
    }
    if (!spans?.length || groups[index].some(group => !group.length)) {
      return plain ? { ...line, time: estimate } : line;
    }
    aligned = (from + spans[0].start) / FRAME_RATE;
    previousEnd = Math.max(previousEnd, from + spans.at(-1).end);
    timedCount++;
    let token = 0;
    const words = wordsFound.map((word, i) => ({
      text: line.text.slice(i ? word.index : 0, wordsFound[i + 1]?.index),
      time: (from + spans[token].start) / FRAME_RATE - shift,
      endTime: (from + spans[(token += groups[index][i].length) - 1].end) / FRAME_RATE - shift,
    }));
    return { ...line, ...(plain ? { time: aligned } : {}), words };
  });
  if (plain) {
    // Estimated and aligned times must stay ordered for the UI.
    for (let index = 1; index < timed.length; index++) {
      if (timed[index].time < timed[index - 1].time) timed[index].time = timed[index - 1].time;
    }
  }
  return { lines: timed, timedCount };
}
