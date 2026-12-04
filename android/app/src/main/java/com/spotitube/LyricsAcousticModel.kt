package com.spotitube

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.io.Closeable
import java.io.File
import java.nio.FloatBuffer

/** Runs the MMS forced-alignment export on the phone CPU. */
internal class LyricsAcousticModel(model: File) : Closeable {
    private val environment = OrtEnvironment.getEnvironment()
    private val session = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(2)
        options.setInterOpNumThreads(1)
        environment.createSession(model.absolutePath, options)
    }

    fun emissions(pcm: FloatArray): Array<FloatArray> {
        val samples = if (pcm.size < 400) pcm.copyOf(400) else pcm
        OnnxTensor.createTensor(environment, FloatBuffer.wrap(samples), longArrayOf(1, samples.size.toLong())).use { input ->
            session.run(mapOf("wav" to input)).use { result ->
                val output = result[0] as OnnxTensor
                val shape = output.info.shape
                check(shape.size == 3 && shape[0] == 1L && shape[2] == 29L) {
                    "Unexpected alignment model output"
                }
                val values = output.floatBuffer
                return Array(shape[1].toInt()) { FloatArray(29).also { values.get(it) } }
            }
        }
    }

    override fun close() = session.close()
}
