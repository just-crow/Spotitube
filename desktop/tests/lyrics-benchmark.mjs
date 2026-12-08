// Benchmarks for the word-timing pipeline. Run with: npm run bench:lyrics
// 1. Token coverage: how many lyric words the old vs new tokenizer can map to
//    acoustic model tokens, per language. Words with no tokens are skipped forever.
// 2. Alignment accuracy: word boundary error on synthetic MMS-like emissions, and the
//    line success rate of the old all-or-nothing strategy vs the new partial strategy.
// 3. Speed: tokenizer throughput and Viterbi alignment cost on a full-length track.
import { performance } from 'node:perf_hooks';
import { romanizeWord, tokensFor, wordsFor } from '../lyrics-text.mjs';
import { align, alignLines, estimateLineTimes, FRAME_RATE } from '../lyrics-align.mjs';

// ---- 1. Token coverage ---------------------------------------------------------------

const corpus = {
  English: ['cause all of me loves all of you', 'love your curves and all your edges',
    "don't ever stop singing tonight", 'perfect caught my attention'],
  Spanish: ['bailando en la oscuridad hasta el amanecer', 'tú me quemas y no puedo más',
    'corazón partido sobre la mesa', 'quiero vivir contigo esta vida'],
  'Serbian Cyrillic': ['ноћас немам никога', 'кад прође све ово време', 'усне гориле од вина',
    'говори ми на ушту своје тајне'],
  'Serbian Latin': ['noćas nemam nikoga', 'kad prođe sve ovo vreme', 'usne gorele od vina',
    ' govori mi na uštu svoje tajne'],
  Russian: ['город под взглядом ночи спит', 'миллионы голосов зовут меня', 'сердце бьётся в такт дождю',
    'и снова осень за окном'],
  Greek: ['θα σε περιμένω εδώ μέχρι το ξημέρωμα', 'η νύχτα μυρίζει γιασαστί', 'μή μου λες ψέματα ξανά',
    'η καρδιά μου χτυπάει για σένα'],
  Hebrew: ['הלילה כל הכוכבים בוכים לך', 'אין לי אף אחד חוץ ממך', 'תגיד לי איך נמשיך מכאן', 'והשקט שומר עלייך'],
  Arabic: ['قلبي معك في كل مكان', 'الليل طويل والنجوم بعيدة', 'أريد أن أعيش معك هذه الأيام',
    'لا تتركني وحيدا هنا'],
  Turkish: ['gözlerinde kayboldum bu gece', 'kalbim seninle atıyor hâlâ', 'bir bakışta bin yıl geçti',
    'yüreğim sende kaldı'],
  Vietnamese: ['em nơi đâu khi bình minh thức giấc', 'tình yêu ấy đã xa mãi thôi', 'đường về nhà đầy những ký ức',
    'mùa thu lá bay trong gió'],
  Albanian: [' zemra ime rron vetëm për ty', 'natën e gjatë të këndova ty', 'sytë e tu më kanë zaptuar', 'pritet pranvera pa ty'],
  German: ['ich laufe durch die Straßen der Nacht', 'du bist das Licht das mich versteht', 'ohne dich zählt keine Stunde',
    'unser Herz schlägt tausendmal'],
  French: ['je danse avec le vent de la nuit', 'ton sourire éclaire mes orages', 'sans toi le temps se fige',
    'notre amour brûle encore'],
  Polish: ['serce bije do ciebie w noc', 'nie pytaj mnie o jutro', 'odnaleźliśmy siebie we mgle', 'dziś odlatujemy stąd'],
};

// The tokenizer used before this branch, kept as the baseline.
const oldLabels = "-aienoutsrmkldghybpwcvjzf'qx";
const oldCyrillic = Object.fromEntries(Array.from('абвгдђежзијклљмнњопрстћуфхцчџш', (letter, i) =>
  [letter, 'a b v g d dj e z z i j k l lj m n nj o p r s t c u f h c c dz s'.split(' ')[i]]));
const oldWordsFor = text => [...text.matchAll(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu)];
const oldTokensFor = text => [...[...text.toLowerCase()].map(c => oldCyrillic[c] ?? c).join('')
  .replaceAll('đ', 'dj').replaceAll('’', "'").normalize('NFD')].map(c => oldLabels.indexOf(c)).filter(i => i > 0);

function coverage(tokensForFn) {
  const report = {};
  for (const [language, lines] of Object.entries(corpus)) {
    const words = lines.flatMap(line => oldWordsFor(line).map(match => match[0]));
    const aligned = words.filter(word => tokensForFn(word).length > 0).length;
    report[language] = { words: words.length, aligned, coverage: aligned / words.length };
  }
  return report;
}

// ---- 2. Alignment accuracy -----------------------------------------------------------

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const silent = () => { const frame = new Float32Array(28).fill(-5); frame[0] = -0.02; return frame; };

/** A recording of `lines` sung at the given anchor offsets, with noise. */
function synthesizeSong(lines, offsets, random) {
  const frames = [silent()];
  const truth = [];
  for (const [index, line] of lines.entries()) {
    const startFrame = Math.round(offsets[index] * FRAME_RATE);
    while (frames.length < startFrame) frames.push(silent());
    const spans = [];
    for (const token of line.tokens) {
      const duration = 3 + Math.floor(random() * 3); // 60-100 ms per character
      spans.push({ start: frames.length, end: frames.length + duration });
      for (let repeat = 0; repeat < duration; repeat++) {
        const frame = new Float32Array(28).fill(-5);
        frame[token] = -0.02;
        frames.push(frame);
      }
      frames.push(silent());
    }
    frames.length--;
    let cursor = 0;
    for (const word of line.words) {
      const first = spans[cursor];
      cursor += word.tokens;
      const last = spans[cursor - 1];
      truth.push({ index, word: word.text, start: first.start / FRAME_RATE, end: last.end / FRAME_RATE });
    }
    frames.push(silent(), silent());
  }
  return {
    frames: frames.map(frame => random() < 0.15
      ? Float32Array.from(frame, value => value - random() * 0.7) : frame),
    truth,
  };
}

const matchAll = text => [...text.matchAll(/\w+/g)];

/** Old worker strategy: pads 0.25/1.5 s, single global pass for plain, throw on any
 *  unconfident plain line; unconfident synced lines are dropped. */
function oldStrategy({ frames, lines, durationSeconds }) {
  const plain = !Number.isFinite(lines[0].time);
  const groups = lines.map(line => matchAll(line.text).map(word => tokensFor(word[0])));
  const all = plain ? align(frames, groups.flat(2)) : undefined;
  if (plain && !all) return { lines: [], timedCount: 0, failed: 'global' };
  const times = plain ? estimateLineTimes(lines, groups, durationSeconds) : lines.map(l => l.time);
  let cursor = 0, previous = 0;
  const timed = lines.map((line, index) => {
    const target = groups[index].flat();
    let spans, from = 0;
    if (plain) {
      spans = all.slice(cursor, cursor += target.length);
      if (!spans.length || spans.at(-1).end - spans[0].start > 750) return { ...line };
      const mean = spans.reduce((sum, span) => sum + span.score / (span.end - span.start), 0) / spans.length;
      if (mean < -4) return { ...line };
    } else if (target.length) {
      const end = times[index + 1] ?? times[index] + 8;
      for (const pad of [0.25, 1.5]) {
        from = Math.min(frames.length, Math.max(previous, Math.floor((times[index] - pad) * FRAME_RATE)));
        const to = Math.floor(Math.min(end + pad, times[index] + 15) * FRAME_RATE);
        spans = align(frames.slice(from, to), target);
        const mean = spans && spans.reduce((sum, span) => sum + span.score / (span.end - span.start), 0) / spans.length;
        if (mean >= -4) break;
        spans = undefined;
      }
      if (!spans) return { ...line };
    }
    previous = from + (spans.at(-1)?.end ?? 0);
    let token = 0;
    const words = matchAll(line.text).map((word, i) => ({
      text: word[0],
      time: (from + spans[token].start) / FRAME_RATE,
      endTime: (from + spans[(token += groups[index][i].length) - 1].end) / FRAME_RATE,
    }));
    return { ...line, time: plain ? words[0].time : line.time, words };
  });
  const timedCount = timed.filter(line => line.words?.length).length;
  return { lines: plain && timedCount < lines.length ? [] : timed, timedCount };
}

/** New worker strategy: alignLines with the padding ladder and partial results. */
function newStrategy({ frames, lines, durationSeconds }) {
  return alignLines({ frames, lines, wordsFor, tokensFor, durationSeconds });
}

function accuracyTrial(strategy, random, drift = 2.2) {
  const songLines = ['we are singing in the wind', 'hold me closer while the night', 'every heartbeat calls your name',
    'under starlight we belong', 'and the morning finds us here'];
  const words = songLines.map(text => matchAll(text).map(word => ({ text: word[0], tokens: tokensFor(word[0]).length })));
  const lines = songLines.map((text, index) => ({
    text, tokens: words[index].flatMap(word => tokensFor(word.text)),
    words: words[index], time: index * 6, start: index * 6,
  }));
  // Each line's real vocals drift symmetrically from its anchor, as happens with
  // lrclib timings: vocals can start before or after the line timestamp.
  const offsets = lines.map(line => line.start + (random() * 2 - 1) * drift);
  const { frames, truth } = synthesizeSong(lines, offsets, random);
  const result = strategy({ frames, lines: songLines.map((text, index) => ({ text, time: lines[index].time })),
    durationSeconds: frames.length / FRAME_RATE });
  const recovered = result.lines.flatMap((line, index) => (line.words ?? []).map(word => ({ index, word })));
  const errors = recovered.map(({ index, word }) => {
    const actual = truth.find(entry => entry.index === index && entry.word === word.text.trim());
    return actual ? Math.abs(word.time - actual.start) : null;
  }).filter(error => error !== null);
  const lineHits = new Set(recovered.map(({ index }) => index)).size;
  return {
    timedLines: lineHits,
    totalLines: songLines.length,
    timedWords: errors.length,
    totalWords: truth.length,
    maeSeconds: errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : null,
    maxErrorSeconds: errors.length ? Math.max(...errors) : null,
  };
}

function plainTrial(strategy, random) {
  // Plain lyrics where two lines are phantom text that is never sung — the recording
  // only contains the five good lines. All-or-nothing strategies lose the whole song.
  const songLines = ['we are singing in the wind', 'qxzjv bkvqx', 'hold me closer while the night',
    'every heartbeat calls your name', 'under starlight we belong', 'qxzj vbk qx',
    'and the morning finds us here'];
  const bad = new Set([1, 5]);
  const good = songLines.filter((_, index) => !bad.has(index));
  const goodWords = good.map(text => matchAll(text).map(word => ({ text: word[0], tokens: tokensFor(word[0]).length })));
  const sung = good.map((text, index) => ({
    text, tokens: goodWords[index].flatMap(word => tokensFor(word.text)),
    words: goodWords[index], start: 3 + index * 5,
  }));
  const offsets = sung.map(line => line.start + random() * 0.5);
  const { frames } = synthesizeSong(sung, offsets, random);
  const words = songLines.map(text => matchAll(text).map(word => ({ text: word[0], tokens: tokensFor(word[0]).length })));
  const result = strategy({ frames, lines: songLines.map(text => ({ text })), durationSeconds: frames.length / FRAME_RATE });
  return { timedLines: result.timedCount, totalLines: songLines.length,
    words: result.lines.filter(l => l.words?.length).reduce((sum, l) => sum + l.words.length, 0),
    totalWords: words.reduce((sum, w) => sum + w.length, 0) };
}

function offsetTrial(random, drift, correction) {
  const songLines = ['we are singing in the wind', 'hold me closer while the night',
    'every heartbeat calls your name', 'under starlight we belong', 'and the morning finds us here'];
  const words = songLines.map(text => matchAll(text).map(word => ({ text: word[0], tokens: tokensFor(word[0]).length })));
  const sung = songLines.map((text, index) => ({
    text, tokens: words[index].flatMap(word => tokensFor(word.text)), words: words[index], start: 4 + index * 6,
  }));
  const { frames, truth } = synthesizeSong(sung, sung.map(line => line.start), random);
  // Every written timestamp is `drift` seconds away from the vocals; `correction` is
  // the offset a listener would dial in to compensate.
  const result = alignLines({
    frames,
    lines: songLines.map((text, index) => ({ text, time: sung[index].start + drift })),
    wordsFor, tokensFor, durationSeconds: frames.length / FRAME_RATE, offset: correction,
  });
  const recovered = result.lines.flatMap((line, index) => (line.words ?? []).map(word => ({ index, word })));
  const errors = recovered.map(({ index, word }) => {
    const actual = truth.find(entry => entry.index === index && entry.word === word.text.trim());
    // word.time is in lyric coordinates; the player adds the offset back when playing.
    return actual ? Math.abs(word.time + correction - actual.start) : null;
  }).filter(error => error !== null);
  return {
    timedLines: new Set(recovered.map(({ index }) => index)).size,
    totalLines: songLines.length,
    timedWords: errors.length,
    totalWords: truth.length,
    meanError: errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : null,
  };
}

function runAccuracy(trials = 40) {
  const random = mulberry32(1234);
  const runs = {};
  for (const [name, strategy] of Object.entries({ old: oldStrategy, new: newStrategy })) {
    const results = Array.from({ length: trials }, () => accuracyTrial(strategy, random));
    const timedLines = results.reduce((sum, r) => sum + r.timedLines, 0);
    const totalLines = results.reduce((sum, r) => sum + r.totalLines, 0);
    const timedWords = results.reduce((sum, r) => sum + r.timedWords, 0);
    const totalWords = results.reduce((sum, r) => sum + r.totalWords, 0);
    const errors = results.filter(r => r.maeSeconds !== null);
    runs[name] = {
      timedLines, totalLines, timedWords, totalWords,
      lineSuccessRate: timedLines / totalLines,
      wordSuccessRate: timedWords / totalWords,
      meanError: errors.length ? errors.reduce((sum, r) => sum + r.maeSeconds, 0) / errors.length : null,
      worstError: errors.length ? Math.max(...errors.map(r => r.maxErrorSeconds)) : null,
    };
  }
  const plainRandom = mulberry32(5678);
  for (const [name, strategy] of Object.entries({ oldPlain: oldStrategy, newPlain: newStrategy })) {
    const results = Array.from({ length: trials }, () => plainTrial(strategy, plainRandom));
    runs[name] = {
      timedLines: results.reduce((sum, r) => sum + r.timedLines, 0),
      totalLines: results.reduce((sum, r) => sum + r.totalLines, 0),
      timedWords: results.reduce((sum, r) => sum + r.words, 0),
      totalWords: results.reduce((sum, r) => sum + r.totalWords, 0),
    };
  }
  return runs;
}

// ---- 3. Speed ------------------------------------------------------------------------

function speed() {
  const allWords = Object.values(corpus).flat().flatMap(line => oldWordsFor(line).map(match => match[0]));
  const repeated = Array.from({ length: 2000 }, () => allWords).flat();
  let start = performance.now();
  for (const word of repeated) tokensFor(word);
  const tokenizeMs = performance.now() - start;

  const random = mulberry32(42);
  const frames = Array.from({ length: 27000 }, () => { // 9 minutes at 50 fps
    const frame = new Float32Array(28).fill(-5);
    frame[0] = -0.02;
    return frame;
  });
  const tokens = tokensFor('we are singing in the wind tonight and forever until the morning comes');
  start = performance.now();
  align(frames, tokens);
  const alignMs = performance.now() - start;
  return { wordsTokenized: repeated.length, tokenizeMs, alignMs, alignSeconds: 27000 / FRAME_RATE };
}

// ---- Report --------------------------------------------------------------------------

console.log('\n=== 1. Token coverage (words mappable to acoustic tokens) ===');
const oldReport = coverage(oldTokensFor);
const newReport = coverage(tokensFor);
console.log('language'.padEnd(18), 'words', 'old', 'new', 'old %', 'new %');
let oldTotal = 0, newTotal = 0, allWords = 0;
for (const language of Object.keys(corpus)) {
  const before = oldReport[language], after = newReport[language];
  oldTotal += before.aligned; newTotal += after.aligned; allWords += before.words;
  console.log(language.padEnd(18), String(before.words).padStart(5),
    String(before.aligned).padStart(4), String(after.aligned).padStart(4),
    (before.coverage * 100).toFixed(0).padStart(5) + '%',
    (after.coverage * 100).toFixed(0).padStart(5) + '%');
}
console.log('TOTAL'.padEnd(18), String(allWords).padStart(5),
  String(oldTotal).padStart(4), String(newTotal).padStart(4),
  (oldTotal / allWords * 100).toFixed(1).padStart(5) + '%',
  (newTotal / allWords * 100).toFixed(1).padStart(5) + '%');

console.log('\n=== 2. Alignment accuracy (40 synthetic recordings, anchors drift ±2.2 s) ===');
const accuracy = runAccuracy();
for (const name of ['old', 'new']) {
  const stats = accuracy[name];
  console.log(`synced ${name}: lines word-timed ${stats.timedLines}/${stats.totalLines}` +
    ` (${(stats.lineSuccessRate * 100).toFixed(0)}%), words ${stats.timedWords}/${stats.totalWords}` +
    ` (${(stats.wordSuccessRate * 100).toFixed(0)}%),` +
    ` mean boundary error ${stats.meanError === null ? 'n/a' : (stats.meanError * 1000).toFixed(0) + ' ms'}` +
    `, worst ${stats.worstError === null ? 'n/a' : (stats.worstError * 1000).toFixed(0) + ' ms'}`);
}
for (const name of ['oldPlain', 'newPlain']) {
  const stats = accuracy[name];
  console.log(`plain  ${name}: lines word-timed ${stats.timedLines}/${stats.totalLines}` +
    ` (${(stats.timedLines / stats.totalLines * 100).toFixed(0)}%), words ${stats.timedWords}/${stats.totalWords}` +
    ` (${(stats.timedWords / stats.totalWords * 100).toFixed(0)}%) — two phantom lines are never sung`);
}

console.log('\n=== 2b. Per-track offset (written timestamps all 4.5 s off) ===');
{
  const drift = 4.5;
  const before = offsetTrial(mulberry32(9100), drift, 0);
  const after = offsetTrial(mulberry32(9100), drift, -drift);
  const show = (label, r) => console.log(`${label}: lines ${r.timedLines}/${r.totalLines},` +
    ` words ${r.timedWords}/${r.totalWords}, mean boundary error ` +
    `${r.meanError === null ? 'n/a' : (r.meanError * 1000).toFixed(0) + ' ms'}`);
  show('without offset', before);
  show('with offset   ', after);
}

console.log('\n=== 3. Speed ===');
const timing = speed();
console.log(`tokenized ${timing.wordsTokenized} words in ${timing.tokenizeMs.toFixed(0)} ms` +
  ` (${(timing.wordsTokenized / timing.tokenizeMs * 1000).toFixed(0)} words/s)`);
console.log(`aligned a 9-minute track (${timing.alignSeconds.toFixed(0)} s audio) in ${timing.alignMs.toFixed(0)} ms`);

export { coverage, runAccuracy, speed };
