package com.spotitube

/**
 * Aligns an exact token sequence against frame-level CTC log probabilities.
 * Backtracking returns the frames occupied by each token, including repeats.
 */
internal object LyricsAlignment {
    data class Span(val startFrame: Int, val endFrame: Int, val meanLogProbability: Double)

    fun align(
        frames: Array<FloatArray>,
        tokens: IntArray,
        blank: Int = 0,
        canceled: () -> Boolean = { false },
    ): List<Span>? {
        if (tokens.isEmpty()) return emptyList()
        if (frames.isEmpty() || tokens.any { it == blank || it !in frames[0].indices }) return null
        val states = tokens.size * 2 + 1
        if (states.toLong() * frames.size > 80_000_000) return null
        val steps = Array(frames.size) { ByteArray((states + 3) / 4) }
        val labels = IntArray(states) { state -> if (state % 2 == 0) blank else tokens[state / 2] }
        var previous = FloatArray(states) { Float.NEGATIVE_INFINITY }
        var current = previous.copyOf()
        previous[0] = 0f
        for ((frame, probabilities) in frames.withIndex()) {
            if (canceled()) return null
            for (state in labels.indices) {
                var best = previous[state]
                var step = 0
                if (state > 0 && previous[state - 1] > best) {
                    best = previous[state - 1]
                    step = 1
                }
                if (state > 1 && state % 2 == 1 && labels[state] != labels[state - 2] &&
                    previous[state - 2] > best
                ) {
                    best = previous[state - 2]
                    step = 2
                }
                current[state] = best + probabilities[labels[state]]
                val cell = state / 4
                steps[frame][cell] = (steps[frame][cell].toInt() or (step shl ((state % 4) * 2))).toByte()
            }
            val reusable = previous
            previous = current
            current = reusable
        }

        var state = if (previous.last() >= previous[states - 2]) states - 1 else states - 2
        if (!previous[state].isFinite()) return null
        val starts = IntArray(tokens.size)
        val ends = IntArray(tokens.size)
        val totals = DoubleArray(tokens.size)
        for (frame in frames.indices.reversed()) {
            if (state % 2 == 1) {
                val token = state / 2
                if (ends[token] == 0) ends[token] = frame + 1
                starts[token] = frame
                totals[token] += frames[frame][tokens[token]]
            }
            state -= (steps[frame][state / 4].toInt() ushr ((state % 4) * 2)) and 3
        }
        return tokens.indices.map { index ->
            Span(starts[index], ends[index], totals[index] / (ends[index] - starts[index]))
        }
    }
}
