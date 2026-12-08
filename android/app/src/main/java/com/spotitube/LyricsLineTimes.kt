package com.spotitube

/** Rough line start times for lyrics without timestamps. */
internal object LyricsLineTimes {
    /**
     * Distribute the recording duration proportionally to each line's token count.
     * The result is monotonic and every time lies within [0, durationSeconds].
     */
    fun estimate(counts: List<Int>, durationSeconds: Double): List<Double> {
        val total = counts.sum()
        val seconds = durationSeconds.coerceAtLeast(0.0)
        val times = ArrayList<Double>(counts.size)
        var cumulative = 0
        for (count in counts) {
            times += if (total > 0) cumulative.toDouble() / total * seconds else 0.0
            cumulative += count
        }
        return times
    }
}
