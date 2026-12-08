package com.spotitube

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

internal object LyricsWordTiming {
    private const val FRAME_SECONDS = 0.02

    fun generate(
        audio: File,
        model: File,
        lines: JSONArray,
        offset: Double,
        canceled: () -> Boolean,
        yieldForPlayback: () -> Unit,
        progress: (Double) -> Unit,
    ): JSONArray {
        val output = JSONArray(lines.toString())
        // A per-track offset means the real vocal starts `offset` seconds after the
        // written timestamp. Search there, but keep output in lyric coordinates so the
        // player can keep applying the offset itself. Plain lyrics have no anchor.
        val synced = output.optJSONObject(0)?.optDouble("time", Double.NaN)?.isFinite() == true
        val shift = if (synced) offset else 0.0
        val emissions = mutableListOf<FloatArray>()
        LyricsAcousticModel(model).use { acoustic ->
            LyricsAudioDecoder.decode(audio, canceled) { sample, pcm ->
                yieldForPlayback()
                if (canceled()) throw java.util.concurrent.CancellationException()
                val start = (sample / 320).toInt()
                check(start <= 45_000) { "Recording exceeds the 15-minute analysis limit" }
                val frames = acoustic.emissions(pcm)
                val skipUntil = if (start == 0) 0 else minOf(emissions.size, start + 50)
                while (emissions.size > skipUntil) emissions.removeAt(emissions.lastIndex)
                frames.drop((emissions.size - start).coerceAtLeast(0)).forEach(emissions::add)
                progress(emissions.size * FRAME_SECONDS)
            }
        }
        if (!synced) {
            anchorPlainLyrics(output, emissions, canceled)
        }
        var previousEndFrame = 0
        for (index in 0 until output.length()) {
            if (canceled()) throw java.util.concurrent.CancellationException()
            val line = output.getJSONObject(index)
            val existing = line.optJSONArray("words")
            if (existing != null && existing.length() > 0) {
                // Already word-timed (partial lrcmux timing): keep it and continue after it.
                previousEndFrame = maxOf(previousEndFrame,
                    ((existing.getJSONObject(existing.length() - 1).optDouble("endTime", 0.0) + shift) /
                        FRAME_SECONDS).toInt())
                continue
            }
            if (!line.has("time")) continue
            val start = line.getDouble("time") + shift
            val end = (index + 1 until output.length()).asSequence()
                .map { output.getJSONObject(it).optDouble("time", Double.NaN) + shift }
                .firstOrNull { it.isFinite() && it > start } ?: (start + 8)
            val words = LyricsText.words(line.getString("text"))
            val tokenGroups = words.map { LyricsText.tokens(it.text) }
            if (words.isEmpty() || tokenGroups.any { it.isEmpty() }) continue
            val target = tokenGroups.flatten().toIntArray()
            val (from, spans) = alignLine(emissions, target, start, end, previousEndFrame, canceled)
                ?: continue
            previousEndFrame = from + spans.last().endFrame
            val text = line.getString("text")
            var cursor = 0
            val result = JSONArray()
            for ((wordIndex, word) in words.withIndex()) {
                val first = spans[cursor]
                cursor += tokenGroups[wordIndex].size
                val last = spans[cursor - 1]
                val textStart = if (wordIndex == 0) 0 else word.index
                val textEnd = words.getOrNull(wordIndex + 1)?.index ?: text.length
                result.put(JSONObject().put("text", text.substring(textStart, textEnd))
                    .put("time", (from + first.startFrame) * FRAME_SECONDS - shift)
                    .put("endTime", (from + last.endFrame) * FRAME_SECONDS - shift))
            }
            line.put("words", result)
        }
        return output
    }

    /**
     * Align one line inside a window around its timestamp. Narrow windows cut the vocal
     * head and still look confident, while wide ones can match the neighbouring line's
     * vocals, so every attempt is scored and the best plausible one wins.
     */
    private fun alignLine(
        emissions: List<FloatArray>,
        tokens: IntArray,
        start: Double,
        end: Double,
        previousEndFrame: Int,
        canceled: () -> Boolean,
    ): Pair<Int, List<LyricsAlignment.Span>>? {
        val expected = tokens.size * 0.12 + 0.8
        var best: Pair<Int, List<LyricsAlignment.Span>>? = null
        var bestScore = Double.NEGATIVE_INFINITY
        fun attempt(fromSeconds: Double, toSeconds: Double) {
            val from = (fromSeconds / FRAME_SECONDS).toInt().coerceIn(previousEndFrame, emissions.size)
            val to = (toSeconds / FRAME_SECONDS).toInt().coerceIn(from, emissions.size)
            if (to - from < 2) return
            val spans = LyricsAlignment.align(
                emissions.subList(from, to).toTypedArray(), tokens, canceled = canceled,
            ) ?: return
            if (spans.isEmpty()) return
            val mean = spans.map { it.meanLogProbability }.average()
            if (mean < -4.0) return
            val duration = (spans.last().endFrame - spans.first().startFrame) * FRAME_SECONDS
            if (duration > expected * 1.7 + 0.8) return
            if (mean > bestScore) {
                bestScore = mean
                best = from to spans
            }
        }
        for (pad in listOf(0.25, 1.5, 3.0)) {
            attempt(
                maxOf(start - pad, previousEndFrame * FRAME_SECONDS),
                minOf(end, start + expected + pad),
            )
        }
        // A tighter window still fits the line when the widest one reached a neighbour.
        attempt(
            maxOf(start - 3.0, previousEndFrame * FRAME_SECONDS),
            minOf(end, start + expected + 0.5),
        )
        return best
    }

    /**
     * Give every plain line a timestamp. Confident global spans are used where possible;
     * the rest are estimated proportionally, so one bad line no longer discards the song.
     */
    private fun anchorPlainLyrics(
        lines: JSONArray,
        emissions: List<FloatArray>,
        canceled: () -> Boolean,
    ) {
        val groups = (0 until lines.length()).map { index ->
            LyricsText.words(lines.getJSONObject(index).getString("text")).map { LyricsText.tokens(it.text) }
        }
        val estimates = LyricsLineTimes.estimate(
            groups.map { group -> group.sumOf { it.size } }, emissions.size * FRAME_SECONDS,
        )
        val tokenizable = groups.all { group -> group.all { it.isNotEmpty() } }
        val target = groups.flatten().flatten()
        val all = if (tokenizable && target.isNotEmpty()) {
            LyricsAlignment.align(emissions.toTypedArray(), target.toIntArray(), canceled = canceled)
        } else null
        var cursor = 0
        for ((index, group) in groups.withIndex()) {
            val line = lines.getJSONObject(index)
            val flat = group.flatten()
            var placed: Double? = null
            if (all != null && flat.isNotEmpty()) {
                val spans = all.subList(cursor, cursor + flat.size)
                cursor += flat.size
                val frames = spans.last().endFrame - spans.first().startFrame
                if (spans.map { it.meanLogProbability }.average() >= -4.0 && frames * FRAME_SECONDS <= 15) {
                    placed = spans.first().startFrame * FRAME_SECONDS
                }
            }
            line.put("time", placed ?: estimates[index])
        }
        // Estimated and aligned times must stay ordered for the UI.
        var last = 0.0
        for (index in 0 until lines.length()) {
            val line = lines.getJSONObject(index)
            val time = line.getDouble("time")
            if (time < last) line.put("time", last) else last = time
        }
    }
}
