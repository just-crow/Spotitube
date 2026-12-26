package com.spotitube

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AdaptiveBufferPolicyTest {
    @Test fun profileTableMatchesPlan() {
        assertEquals(750, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.EXCELLENT).startupMs)
        assertEquals(3_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.EXCELLENT).recoveryMs)
        assertEquals(1_500, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.GOOD).startupMs)
        assertEquals(5_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.GOOD).recoveryMs)
        assertEquals(3_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.AVERAGE).startupMs)
        assertEquals(10_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.AVERAGE).recoveryMs)
        assertEquals(90_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.AVERAGE).forwardMs)
        assertEquals(6_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.POOR).startupMs)
        assertEquals(15_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.POOR).recoveryMs)
        assertEquals(120_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.POOR).forwardMs)
        assertEquals(10_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.UNSTABLE).startupMs)
        assertEquals(25_000, AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.UNSTABLE).recoveryMs)
    }

    @Test fun classificationUsesBitrateRatioAndInterruptions() {
        // 320 kbps stream, 10 Mbps measured = 31x headroom.
        assertEquals(AdaptiveBufferPolicy.Quality.EXCELLENT,
            AdaptiveBufferPolicy.classify(10_000_000 / 8, 320_000, 0, true))
        assertEquals(AdaptiveBufferPolicy.Quality.POOR,
            AdaptiveBufferPolicy.classify(320_000 / 8, 320_000, 0, true))
        // One interruption demotes one level (excellent -> good).
        assertEquals(AdaptiveBufferPolicy.Quality.GOOD,
            AdaptiveBufferPolicy.classify(10_000_000 / 8, 320_000, 1, true))
        assertEquals(AdaptiveBufferPolicy.Quality.UNSTABLE,
            AdaptiveBufferPolicy.classify(10_000_000 / 8, 320_000, 0, false))
    }

    @Test fun requiredMsCapsAtRemainingAndScalesWithRate() {
        val profile = AdaptiveBufferPolicy.profileFor(AdaptiveBufferPolicy.Quality.GOOD)
        assertEquals(1_500, AdaptiveBufferPolicy.requiredMs(profile, false, 200_000, 1f))
        assertEquals(800, AdaptiveBufferPolicy.requiredMs(profile, false, 800, 1f))
        assertEquals(3_000, AdaptiveBufferPolicy.requiredMs(profile, false, 200_000, 2f))
        assertEquals(5_000, AdaptiveBufferPolicy.requiredMs(profile, true, 200_000, 1f))
    }

    @Test fun preloadAllowedWhenRemainderFullyBuffered() {
        // Old behaviour required a flat 30 s ahead; near the end of a song a
        // fully-buffered remainder must enable preloading immediately.
        assertTrue(AdaptiveBufferPolicy.canPreload(12_000, 12_000, 30_000))
        assertFalse(AdaptiveBufferPolicy.canPreload(5_000, 120_000, 30_000))
        assertTrue(AdaptiveBufferPolicy.canPreload(30_000, 120_000, 30_000))
        assertTrue(AdaptiveBufferPolicy.canStart(800, 800, 1_500))
    }

    @Test fun hysteresisDowngradesFastUpgradesSlowly() {
        val policy = AdaptiveBufferPolicy()
        // Starts GOOD; excellent sample once is not enough to upgrade.
        policy.update(10_000_000 / 8, 320_000, 0, true, 0)
        assertEquals(AdaptiveBufferPolicy.Quality.GOOD, policy.quality())
        policy.update(10_000_000 / 8, 320_000, 0, true, 500)
        assertEquals(AdaptiveBufferPolicy.Quality.EXCELLENT, policy.quality())
        // A single bad sample downgrades immediately.
        policy.update(1, 320_000, 3, true, 1000)
        assertEquals(AdaptiveBufferPolicy.Quality.UNSTABLE, policy.quality())
    }

    @Test fun preloadGatingHonoursAdaptiveTargetsAndPrefs() {
        val policy = AdaptiveBufferPolicy()
        // GOOD profile forward target is 60 s; the old fixed 30 s gate must not apply.
        assertFalse(policy.preloadAllowed(30_000, 200_000, false, true))
        assertTrue(policy.preloadAllowed(60_000, 200_000, false, true))
        assertTrue(policy.preloadAllowed(12_000, 12_000, false, true))
        // Battery saver disables speculative preload.
        assertFalse(policy.preloadAllowed(60_000, 200_000, true, true))
        // Metered + reduce mobile data disables preload even on a GOOD link.
        policy.setMetered(true)
        assertFalse(policy.preloadAllowed(60_000, 200_000, false, true))
        assertTrue(policy.preloadAllowed(60_000, 200_000, false, false))
    }

    @Test fun legacyProfileWhenAdaptiveDisabled() {
        val policy = AdaptiveBufferPolicy()
        policy.setAdaptive(false)
        assertEquals(5_000, policy.profile().startupMs)
        assertEquals(15_000, policy.profile().recoveryMs)
    }
}
