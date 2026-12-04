package com.spotitube

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LyricsAlignmentTest {
    private fun frames(vararg labels: Int): Array<FloatArray> =
        Array(labels.size) { index -> FloatArray(3) { label -> if (label == labels[index]) 0f else -20f } }

    @Test fun alignsRepeatedCharactersAcrossBlankFrames() {
        val spans = LyricsAlignment.align(frames(0, 1, 1, 0, 1, 2, 0), intArrayOf(1, 1, 2))
        assertEquals(listOf(1 to 3, 4 to 5, 5 to 6), spans?.map { it.startFrame to it.endFrame })
    }

    @Test fun allowsUnmatchedIntroAndOutro() {
        val spans = LyricsAlignment.align(frames(0, 0, 0, 2, 2, 1, 0, 0), intArrayOf(2, 1))
        assertEquals(listOf(3 to 5, 5 to 6), spans?.map { it.startFrame to it.endFrame })
    }

    @Test fun rejectsImpossibleAndCanceledAlignments() {
        assertNull(LyricsAlignment.align(frames(1, 1), intArrayOf(1, 1)))
        assertNull(LyricsAlignment.align(frames(1), intArrayOf(1), canceled = { true }))
    }
}
