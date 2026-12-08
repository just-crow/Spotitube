# Windows desktop 1.0.0 verification

## Desktop 1.0.4 automatic updates

Verified a real update on the installed Windows application, rather than only simulated updater events:

- Gracefully closed installed 1.0.0 and installed the updater bootstrap. Existing Local Storage files were byte-for-byte unchanged before the first new launch.
- Published verified installers first, then the HTTPS desktop feed. GitHub's installer SHA-256 matched the local verified build; the feed carries the build's SHA-512 and exact file length.
- The installed app downloaded 1.0.3 and 1.0.4 through electron-updater, reporting real percentage/byte progress in Settings. Downloaded cached installers matched the verified local release files. An initial pre-publication 404 remained a retryable error and recovered after the feed was published.
- Exercised **Restart and install**. Caught Windows shortcut-broker relaunch failing in the first attempt; the 1.0.4 installer now directly launches the installed executable only when a silent forced restart is requested.
- The actual 1.0.3 → 1.0.4 in-app update installed successfully and automatically reopened the visible application. The installed executable reports 1.0.4.0; the running bridge reports 1.0.4 and the feed check reports **up-to-date**.
- Compared hashes of the saved-video, playlist, and likes records across the upgrade: all 208 saved videos and both playlists were unchanged.
- Closed the inspection instance and reopened the installed app normally, without debugging or audio-muting flags.
- Thirteen automated tests, TypeScript checking, the Windows production build, and GitHub's Windows build job pass.

Automatic checks run after launch and every six hours. Downloads do not automatically restart playback; a ready update applies on normal quit or by the user's Restart and install action. The install-on-normal-quit flag is covered by focused tests; the live installer transition above used the explicit restart action. Windows installers remain unsigned, with SHA-512 download verification and an HTTPS repository-controlled feed. Android's update manifest is unchanged.

## Desktop 1.0.1 loading fix

Reproduced immediate HTTP 403 responses for freshly extracted stream URLs. The **same URL** returned HTTP 206 after a 3.2-second wait: 32 KiB in 54 ms, 256 KiB in 134 ms. The resolver now waits 3.1 seconds and probes readiness before handing a URL to the player; it retries readiness on the same address rather than immediately creating a new unready address. Extraction is bounded to 20 seconds. Actual audio requests are capped at 512 KiB, with a 12-second inactivity timeout refreshed as data arrives. Switching selections cancels obsolete preparation. Prepared next-song playback reuses the same audio element and audio graph.

Measured through the real UI, with a fresh desktop profile and live YouTube streams:

| Song | Cold time to decoded playback |
| --- | ---: |
| Rick Astley — Never Gonna Give You Up | 9,358 ms |
| Daft Punk — One More Time | 8,972 ms |
| Foo Fighters — Everlong | 9,281 ms |

All three played successfully without recovery attempts. The final packaged 1.0.1 application also passed a fresh-profile cold start in 10,815 ms with a non-silent decoded audio signal. A prepared next-song transition took 30 ms and produced a non-silent decoded audio signal. These are local measurements, not a promise of identical timings on other networks. First-time extraction still costs several seconds. Eleven focused automated tests pass, including stream readiness, canceled preparation, rejected-stream cache protection, bounded online ranges, and reuse of the prepared audio element. The phone playback implementation is unchanged.

## Original desktop checks

Verified locally on Windows x64, November 8, 2026:

- TypeScript check and production asset build pass.
- Windows NSIS installer builds successfully with the application icon and bundled tools.
- Packaged `win-unpacked/Spotitube.exe` launches without a development server or Python installation.
- Live YouTube metadata and music search return titles, thumbnails, and artist names. Search was checked with Rick Astley and Daft Punk queries.
- Live extracted audio advances and produces a nonzero decoded audio signal (RMS measured with the test window muted).
- A real 3,433,755-byte song download completed and matched the server's expected byte count.
- Completed download survived app restart and played through the packaged application's offline route with a nonzero audio signal. Offline range tests explicitly fail if any internet fetch is attempted.
- Navigating between Library and Offline preserves playback; closing the app ends playback. No test audio is left playing.
- Word-synced lyrics and the animated full-screen panel render in the desktop window.
- Window sizes 860×620, 1024×768, 1366×768, and 1920×1080 have no page-width overflow; the bottom player remains visible.
- Six automated tests cover three concurrent downloads plus queued items, duplicates, cancel/retry, interrupted/corrupt transfers, persistence, offline range requests, origin rejection, stable queue identities, rapid track changes, paused preparation, automatic transitions, and repeat.

Limits: the installer is unsigned; its interactive installation wizard and Windows upgrades have not been exercised. Live playlist pagination, account Sync, OS media keys, prolonged weak-network behavior, and audio output across different sound devices have not received a full end-to-end regression on Windows. Three-download concurrency uses a deterministic local fixture server; one real YouTube download was verified. Linux and macOS builds are not delivered. The Android update feed is unchanged.

## Faster stream resolution (desktop 1.0.7 follow-up)

Music fetch was slow because every track paid three serial costs: a full yt-dlp
extraction, a hardcoded 3.1-second activation sleep, and a cache that expired
after five minutes even though googlevideo URLs carry roughly six hours of
validity. Android re-extracted on every play with no cache at all.

Changes, measured against live YouTube on the build machine:

- The fixed activation sleep is now a probe loop: probe, retry every 350 ms for
  up to 4.5 s, stop at the first ready response. Fresh URLs usually answer on
  the first or second probe, removing about 2.5 s from every cold start.
- The stream cache now follows the URL's own `expire` parameter (10-minute
  safety margin, capped at five hours) instead of five minutes, and is
  persisted to `stream-cache.json` in userData, so replays skip extraction
  across app restarts.
- A stale address that returns 403 mid-playback triggers exactly one silent
  re-resolve and retries the range request instead of surfacing an error.
- Android resolves into the same kind of URL cache, invalidated on the retry
  path, so replays, repeat mode and queue edits no longer re-extract.

Measured: desktop cold resolve 7,735 ms with warm repeat 0 ms (cache hit, was a
second full extraction). Android cold-to-playing 3,695 ms / 3,595 ms for two
fresh tracks, warm repeats 70 ms and 85 ms — replays went from another full
extraction to under 100 ms. Twenty-four automated tests pass, including new
coverage for the probe loop, expiry-derived cache lifetime, the disk cache
round trip, and the 403 recovery path.
