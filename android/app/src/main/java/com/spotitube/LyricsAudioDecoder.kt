package com.spotitube

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.File
import java.nio.ByteOrder
import java.util.concurrent.CancellationException

/** Streams PCM chunks to the alignment worker without retaining the decoded track in memory. */
internal object LyricsAudioDecoder {
    private const val SAMPLE_RATE = 16_000
    private const val WINDOW_SAMPLES = 12 * SAMPLE_RATE
    private const val OVERLAP_SAMPLES = 2 * SAMPLE_RATE

    fun decode(file: File, canceled: () -> Boolean, consume: (Long, FloatArray) -> Unit) {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            val track = (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: error("No audio track")
            val format = extractor.getTrackFormat(track)
            extractor.selectTrack(track)
            val codec = MediaCodec.createDecoderByType(requireNotNull(format.getString(MediaFormat.KEY_MIME)))
            try {
                codec.configure(format, null, null, 0)
                codec.start()
                read(codec, extractor, canceled, consume)
            } finally {
                codec.release()
            }
        } finally {
            extractor.release()
        }
    }

    private fun read(
        codec: MediaCodec,
        extractor: MediaExtractor,
        canceled: () -> Boolean,
        consume: (Long, FloatArray) -> Unit,
    ) {
        val info = MediaCodec.BufferInfo()
        val window = FloatArray(WINDOW_SAMPLES)
        var inputEnded = false
        var rate = 0
        var channels = 0
        var phase = 0
        var sum = 0f
        var samples = 0
        var length = 0
        var offset = 0L
        val eos = MediaCodec.BUFFER_FLAG_END_OF_STREAM
        while (!canceled()) {
            if (!inputEnded) {
                val index = codec.dequeueInputBuffer(0)
                if (index >= 0) {
                    val time = extractor.sampleTime
                    val size = extractor.readSampleData(requireNotNull(codec.getInputBuffer(index)), 0)
                    inputEnded = size < 0
                    codec.queueInputBuffer(index, 0, size.coerceAtLeast(0), time.coerceAtLeast(0), if (inputEnded) eos else 0)
                    if (!inputEnded) extractor.advance()
                }
            }
            val index = codec.dequeueOutputBuffer(info, 10_000)
            if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                val format = codec.outputFormat
                rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                require(rate >= SAMPLE_RATE && channels > 0) { "Unsupported audio format" }
                require(!format.containsKey(MediaFormat.KEY_PCM_ENCODING) ||
                    format.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_16BIT) {
                    "Unsupported PCM encoding"
                }
            }
            if (index < 0) continue
            try {
                val buffer = requireNotNull(codec.getOutputBuffer(index)).order(ByteOrder.nativeOrder())
                buffer.position(info.offset)
                buffer.limit(info.offset + info.size)
                while (channels > 0 && buffer.remaining() >= channels * 2) {
                    var mono = 0
                    repeat(channels) { mono += buffer.short.toInt() }
                    sum += mono.toFloat() / (channels * 32768f)
                    samples++
                    phase += SAMPLE_RATE
                    if (phase < rate) continue
                    phase -= rate
                    window[length++] = sum / samples
                    sum = 0f
                    samples = 0
                    if (length == WINDOW_SAMPLES) {
                        if (canceled()) throw CancellationException()
                        consume(offset, window.copyOf())
                        window.copyInto(window, 0, WINDOW_SAMPLES - OVERLAP_SAMPLES)
                        offset += WINDOW_SAMPLES - OVERLAP_SAMPLES
                        length = OVERLAP_SAMPLES
                    }
                }
            } finally {
                codec.releaseOutputBuffer(index, false)
            }
            if ((info.flags and eos) != 0) {
                if (canceled()) throw CancellationException()
                if (length > (if (offset == 0L) 0 else OVERLAP_SAMPLES)) consume(offset, window.copyOf(length))
                return
            }
        }
        throw CancellationException()
    }
}
