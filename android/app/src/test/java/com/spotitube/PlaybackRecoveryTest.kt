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
        assertEquals(-1L, recovery.nextDelayMs(403, false, false))
        assertEquals(0L, recovery.nextDelayMs(403, true, false))
        assertEquals(-1L, recovery.nextDelayMs(403, true, false))
        recovery.reset()
        assertEquals(0L, recovery.nextDelayMs(403, true, false))
    }

    @Test fun rateLimitStopsAndTransientFailuresBackOff() {
        val recovery = PlaybackRecovery()
        assertEquals(-1L, recovery.nextDelayMs(429, true, true))
        assertEquals(1000L, recovery.nextDelayMs(0, true, true))
        assertEquals(3000L, recovery.nextDelayMs(503, true, false))
        assertEquals(8000L, recovery.nextDelayMs(408, true, false))
        assertEquals(-1L, recovery.nextDelayMs(0, true, true))
        recovery.reset()
        assertEquals(-1L, recovery.nextDelayMs(404, true, false))
        assertEquals(1000L, recovery.nextDelayMs(0, true, true))
    }
}
