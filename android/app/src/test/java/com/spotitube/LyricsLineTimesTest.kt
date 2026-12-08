package com.spotitube

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LyricsLineTimesTest {
    @Test fun distributesDurationByTokenCount() {
        assertEquals(listOf(0.0, 25.0, 75.0), LyricsLineTimes.estimate(listOf(2, 4, 2), 100.0))
    }

    @Test fun timesStayMonotonicAndInsideTheRecording() {
        val times = LyricsLineTimes.estimate(listOf(5, 0, 3, 12, 1), 180.0)
        assertEquals(5, times.size)
        assertTrue(times.first() >= 0.0)
        assertTrue(times.last() < 180.0)
        for (index in 1 until times.size) assertTrue(times[index] >= times[index - 1])
    }

    @Test fun handlesEmptyAndSilentInputs() {
        assertTrue(LyricsLineTimes.estimate(emptyList(), 100.0).isEmpty())
        assertEquals(listOf(0.0, 0.0), LyricsLineTimes.estimate(listOf(0, 0), 100.0))
        assertEquals(listOf(0.0, 0.0), LyricsLineTimes.estimate(listOf(3, 3), -5.0))
    }
}
