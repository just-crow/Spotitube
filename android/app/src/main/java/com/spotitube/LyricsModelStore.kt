package com.spotitube

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.CancellationException

internal object LyricsModelStore {
    private const val REVISION = "259b06ee19af763597f91ae34f4760d325109938"
    private const val SHA256 = "31fc3e043343b95073f8eb71967c21a4d4d482bbb97b2200d3d9de9d9a96a186"
    const val NOT_ENOUGH_SPACE = "Not enough space for the lyrics alignment model"
    const val SIZE = 1_262_352_580L

    fun installed(context: Context): File? =
        target(context).takeIf { it.isFile && it.length() == SIZE }

    private fun target(context: Context) = File(context.noBackupFilesDir, "lyrics-mms-fa-" + REVISION + ".onnx")

    @Synchronized
    fun install(context: Context, canceled: () -> Boolean, transferred: (Long) -> Unit): File {
        installed(context)?.let { return it }
        val target = target(context)
        check(context.noBackupFilesDir.usableSpace >= SIZE + 32 * 1024 * 1024) { NOT_ENOUGH_SPACE }
        val temporary = File(target.parentFile, target.name + ".part")
        val digest = MessageDigest.getInstance("SHA-256")
        val connection = URL("https://huggingface.co/toc3/mms-fa-onnx/resolve/" + REVISION + "/model.onnx")
            .openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        try {
            check(connection.responseCode == HttpURLConnection.HTTP_OK) { "Model download failed" }
            var count = 0L
            connection.inputStream.buffered().use { input ->
                temporary.outputStream().buffered().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        if (canceled()) throw CancellationException()
                        val length = input.read(buffer)
                        if (length < 0) break
                        count += length
                        check(count <= SIZE) { "Unexpected model size" }
                        output.write(buffer, 0, length)
                        digest.update(buffer, 0, length)
                        transferred(count)
                    }
                }
            }
            if (canceled()) throw CancellationException()
            check(count == SIZE && digest.digest().joinToString("") { "%02x".format(it) } == SHA256) {
                "Model verification failed"
            }
            check(temporary.renameTo(target)) { "Could not install the lyrics model" }
            return target
        } finally {
            connection.disconnect()
            temporary.delete()
        }
    }

    @Synchronized
    fun remove(context: Context): Boolean {
        val model = target(context)
        return !model.exists() || model.delete()
    }
}
