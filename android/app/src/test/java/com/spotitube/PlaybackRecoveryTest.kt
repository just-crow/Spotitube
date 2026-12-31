package com.spotitube

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackRecoveryTest {
    @Test fun cachedUrlStopsTenMinutesBeforeExpiry() {
        val now = 1_800_000_000_321L
        val seconds = now / 1000
        assertEquals(now, NewPipeAudioResolver.cacheUntil(now, (seconds - 1).toString()))
        assertEquals(now, NewPipeAudioResolver.cacheUntil(now, (seconds + 599).toString()))
        assertEquals(now, NewPipeAudioResolver.cacheUntil(now, (seconds + 600).toString()))
        assertEquals((seconds + 1) * 1000, NewPipeAudioResolver.cacheUntil(now, (seconds + 601).toString()))
        assertEquals(now + 5 * 3_600_000, NewPipeAudioResolver.cacheUntil(now, Long.MAX_VALUE.toString()))
        assertEquals(now + 300_000, NewPipeAudioResolver.cacheUntil(now, null))
        assertEquals(now + 300_000, NewPipeAudioResolver.cacheUntil(now, "invalid"))
    }

    @Test fun online403RefreshesOncePerPlaybackAttempt() {
        val recovery = PlaybackRecovery()
        assertEquals(null, recovery.next(403, false, null, false))
        assertEquals(PlaybackRecovery.Retry(400, false), recovery.next(403, true, 100L, false))
        assertEquals(PlaybackRecovery.Retry(0, true), recovery.next(403, true, 700L, false))
        assertEquals(null, recovery.next(403, true, 100L, false))
        recovery.reset()
        assertEquals(PlaybackRecovery.Retry(0, true), recovery.next(403, true, 10000L, false))
    }

    @Test fun missingOrExpiredOnlineSourceRefreshesOnce() {
        for (status in listOf(404, 410)) {
            val recovery = PlaybackRecovery()
            assertEquals(null, recovery.next(status, false, null, false))
            assertEquals(PlaybackRecovery.Retry(0, true), recovery.next(status, true, null, false))
            assertEquals(null, recovery.next(status, true, null, false))
        }
    }

    @Test fun rateLimitStopsAndTransientFailuresBackOff() {
        val recovery = PlaybackRecovery()
        assertEquals(null, recovery.next(429, true, null, true))
        assertEquals(PlaybackRecovery.Retry(1000, false), recovery.next(0, true, null, true))
        assertEquals(PlaybackRecovery.Retry(3000, false), recovery.next(503, true, null, false))
        assertEquals(PlaybackRecovery.Retry(8000, false), recovery.next(408, true, null, false))
        assertEquals(null, recovery.next(0, true, null, true))
        recovery.reset()
        assertEquals(PlaybackRecovery.Retry(1000, false), recovery.next(0, true, null, true))
    }
}
