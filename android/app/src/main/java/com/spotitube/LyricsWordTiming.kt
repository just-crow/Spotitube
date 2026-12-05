package com.spotitube

import java.io.File
import java.text.Normalizer
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

internal object LyricsWordTiming {
    private const val LABELS = "-aienoutsrmkldghybpwcvjzf'qx"
    private const val FRAME_SECONDS = 0.02
    private val cyrillic = "абвгдђежзијклљмнњопрстћуфхцчџш".toList().zip(
        listOf("a","b","v","g","d","dj","e","z","z","i","j","k","l","lj","m","n","nj","o","p","r","s","t","c","u","f","h","c","c","dz","s")
    ).toMap()
    private val wordPattern = Regex("[\\p{L}\\p{M}]+(?:['’][\\p{L}\\p{M}]+)*")

    fun generate(
        audio: File,
        model: File,
        lines: JSONArray,
        canceled: () -> Boolean,
        yieldForPlayback: () -> Unit,
        progress: (Double) -> Unit,
    ): JSONArray {
        val output = JSONArray(lines.toString())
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
        if (output.optJSONObject(0)?.isNull("time") == true) {
            anchorPlainLyrics(output, emissions, canceled)
        }
        for (index in 0 until output.length()) {
            if (canceled()) throw java.util.concurrent.CancellationException()
            val line = output.getJSONObject(index)
            if (!line.has("time") || line.optJSONArray("words")?.length()?.let { it > 0 } == true) continue
            val start = line.getDouble("time")
            val end = (index + 1 until output.length()).asSequence()
                .map { output.getJSONObject(it).optDouble("time", start) }
                .firstOrNull { it > start } ?: (start + 8)
            val from = ((start - 0.25) / FRAME_SECONDS).toInt().coerceIn(0, emissions.size)
            val to = (minOf(end + 0.25, start + 15) / FRAME_SECONDS).toInt().coerceIn(from, emissions.size)
            val words = wordPattern.findAll(line.getString("text")).toList()
            val tokenGroups = words.map { tokens(it.value) }
            if (tokenGroups.any { it.isEmpty() }) continue
            val spans = LyricsAlignment.align(emissions.subList(from, to).toTypedArray(), tokenGroups.flatMap { it }.toIntArray(), canceled = canceled)
                ?: continue
            if (spans.isEmpty() || spans.map { it.meanLogProbability }.average() < -4.0) continue
            val text = line.getString("text")
            var cursor = 0
            val result = JSONArray()
            for ((wordIndex, word) in words.withIndex()) {
                val first = spans[cursor]
                cursor += tokenGroups[wordIndex].size
                val last = spans[cursor - 1]
                val textStart = if (wordIndex == 0) 0 else word.range.first
                val textEnd = words.getOrNull(wordIndex + 1)?.range?.first ?: text.length
                result.put(JSONObject().put("text", text.substring(textStart, textEnd))
                    .put("time", (from + first.startFrame) * FRAME_SECONDS)
                    .put("endTime", (from + last.endFrame) * FRAME_SECONDS))
            }
            line.put("words", result)
        }
        return output
    }

    private fun anchorPlainLyrics(
        lines: JSONArray,
        emissions: List<FloatArray>,
        canceled: () -> Boolean,
    ) {
        val groups = (0 until lines.length()).map { index ->
            wordPattern.findAll(lines.getJSONObject(index).getString("text"))
                .flatMap { tokens(it.value) }.toList()
        }
        require(groups.all { it.isNotEmpty() }) { "Could not tokenize every line" }
        val spans = LyricsAlignment.align(emissions.toTypedArray(), groups.flatten().toIntArray(), canceled = canceled)
            ?: error("No complete alignment")
        var cursor = 0
        for ((index, group) in groups.withIndex()) {
            val line = spans.subList(cursor, cursor + group.size)
            cursor += group.size
            val frames = line.last().endFrame - line.first().startFrame
            check(line.map { it.meanLogProbability }.average() >= -4.0 && frames * FRAME_SECONDS <= 15) {
                "Could not place every line confidently"
            }
            lines.getJSONObject(index).put("time", line.first().startFrame * FRAME_SECONDS)
        }
    }

    private fun tokens(word: String): List<Int> {
        val romanized = word.lowercase(Locale.ROOT).map { cyrillic[it] ?: it.toString() }.joinToString("")
        val normalized = Normalizer.normalize(romanized.replace("đ", "dj").replace('’', '\''), Normalizer.Form.NFD)
        return normalized.map { LABELS.indexOf(it) }.filter { it > 0 }
    }
}
