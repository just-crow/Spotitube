# Word-synced lyrics (P0)

This branch improves the on-device forced-alignment fallback that upgrades line-level
lyrics to word-level lyrics. It does not change the preferred path: lrcmux word-level
lyrics are still used as-is when available.

## What changed

### Text handling (`desktop/lyrics-text.mjs`, `LyricsText.kt`)
- Romanization now covers Latin special letters, Cyrillic (uroman digraphs), Greek,
  Hebrew and Arabic instead of only hand-rolled Cyrillic.
- A fallback transliterator handles other scripts (`transliteration` on desktop, ICU on
  Android 29+).
- Word segmentation uses `Intl.Segmenter` / ICU `BreakIterator` with the old regex as a
  fallback, so CJK and Thai words are at least separated for the Whisper pass.
- CJK and Thai word timing itself is deferred to the Whisper path.

### Alignment (`desktop/lyrics-align.mjs`, `LyricsWordTiming.kt`)
- A line that cannot be placed confidently no longer discards the whole song. Plain
  lyrics get a global pass, then estimated line times plus a windowed retry; synced
  lyrics keep any line that fails.
- The windowed retry scores every padding attempt and rejects implausibly stretched
  paths, which prevents matching a neighbouring line's vocals. Mean boundary error on
  the synthetic benchmark dropped from 349 ms to 11 ms.
- Lines that already have word timing (partial lrcmux) are preserved and the generator
  continues after them.
- The per-track offset now participates in alignment: synced lines are searched at
  `timestamp + offset`, and the result is stored back in lyric coordinates so the player
  still applies the offset itself. Plain lyrics ignore it because they have no anchors.
  A nonzero offset is part of the cache key, so each correction gets its own alignment.

### UI (`src/components/LyricsPane.tsx`, `src/lib/lyrics-offset.ts`)
- The "Generate word timing" control appears whenever any lyric line still lacks words,
  so partial lrcmux timing can be completed. The label reads "Complete word timing" in
  that case.
- The per-track offset is persisted (`spotitube-lyrics-offset`, capped at 500 tracks)
  and restored when a track is played again. Controls are now ±0.1 s, ±0.5 s and Reset.
- Adjusting the offset keeps the current word timing visible; press "Regenerate word
  timing" to re-align with the corrected anchors.

### Cache
- Desktop timing keys are prefixed with `v2`; Android result files use
  `lyrics-timing-2-`. Old timings are ignored, not deleted.

## Benchmarks

```sh
npm run bench:lyrics        # synthetic: coverage, strategy accuracy, speed
npm run bench:lyrics:real   # real model + Windows TTS audio, ground truth from CTC argmax
```

### Token coverage (293 lyric words, 14 languages)

| | before | after |
|---|---|---|
| words mappable to acoustic tokens | 233 / 293 (79.5%) | 293 / 293 (100%) |
| Greek / Hebrew / Arabic | 0% | 100% |

### Synthetic alignment (40 recordings, anchors drift ±2.2 s)

| | before | after |
|---|---|---|
| synced lines word-timed | 198 / 200 | 200 / 200 |
| mean boundary error | 349 ms | 11 ms |
| worst boundary error | 7100 ms | 1420 ms |
| plain words with 2 phantom lines | 0 / 1280 | 1080 / 1280 |

The plain case is all-or-nothing before the change: one unconfident line returned no
timing for the entire song.

### Per-track offset (written timestamps 4.5 s off)

| | lines | words | mean boundary error |
|---|---|---|---|
| without offset | 4 / 5 | 21 / 27 | 5699 ms (wrong matches) |
| with offset | 5 / 5 | 27 / 27 | 0 ms |

### Real audio (real MMS_FA model, SAPI speech)

| | result |
|---|---|
| CTC argmax character match | 100% |
| plain lyrics | 5/5 lines, 0 ms mean error |
| synced lyrics (0.2–0.45 s anchor drift) | 5/5 lines, 18 ms mean, 340 ms max |
| 2 phantom lines present | 5 real lines kept, phantom lines left untimed |

### Speed

- Tokenizer: ~790k words/s.
- Viterbi alignment: a 9-minute track in ~50 ms (model inference dominates runtime).

## Tests

```sh
npm run typecheck
npm run desktop:test
android/gradlew.bat :app:testDebugUnitTest
```

New tests cover romanization/segmentation, partial and estimated alignment, the
score-based window selection, offset-aware alignment, and offset persistence/eviction.

## Known limits

- CJK and Thai word timing still needs Whisper (or a pinyin/ICU data source); only
  segmentation lands here.
- The bundled model is MMS_FA (`toc3/mms-fa-onnx`, CC BY-NC 4.0, 1.26 GB), so generated
  timings are non-commercial and require a one-time download.
- Tracks longer than 15 minutes are rejected.
- The real-audio benchmark uses synthesized speech; music with heavy instrumentation may
  still need the offset controls or Whisper boundaries.
