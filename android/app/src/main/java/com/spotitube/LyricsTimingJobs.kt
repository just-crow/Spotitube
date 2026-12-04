package com.spotitube

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

internal object LyricsTimingJobs {
    private val executor = Executors.newSingleThreadExecutor()
    @Volatile private var running = false
    @Volatile private var canceled = false
    @Volatile private var status = "{}"

    @JvmStatic fun snapshot(): String = status
    @JvmStatic fun cancel() { canceled = true }
    @JvmStatic fun installed(context: Context): Boolean = LyricsModelStore.installed(context) != null

    private fun resultFile(context: Context, id: String, lyrics: String): File {
        val key = MessageDigest.getInstance("SHA-256").digest((id + "\n" + lyrics).toByteArray())
            .joinToString("") { "%02x".format(it) }
        return File(context.noBackupFilesDir, "lyrics-timing-1-" + key + ".json")
    }

    @JvmStatic fun result(context: Context, id: String, lyrics: String): String =
        runCatching { AtomicFile(resultFile(context, id, lyrics)).readFully().decodeToString() }.getOrDefault("")

    @JvmStatic @Synchronized
    fun start(context: Context, id: String, lyrics: String): Boolean {
        if (running || !id.matches(Regex("[A-Za-z0-9_-]{11}")) || lyrics.length > 200_000) return false
        running = true
        canceled = false
        val app = context.applicationContext
        fun report(stage: String, progress: Double = 0.0) {
            status = JSONObject().put("id", id).put("stage", stage).put("progress", progress).toString()
        }
        report("Preparing")
        executor.execute {
            var temporary: File? = null
            try {
                val lines = JSONArray(lyrics)
                val model = LyricsModelStore.install(app, { canceled }) {
                    report("Downloading model", it.toDouble() / LyricsModelStore.SIZE)
                }
                val audio = OfflineStore.fileFor(app, id) ?: File.createTempFile("lyrics-", ".audio", app.cacheDir).also {
                    temporary = it
                    report("Fetching audio")
                    fetchAudio(id, it)
                }
                report("Aligning lyrics")
                val timed = LyricsWordTiming.generate(audio, model, lines, { canceled }) {
                    report("Aligning lyrics", it)
                }
                if (!canceled) {
                    check((0 until timed.length()).any { timed.getJSONObject(it).has("words") }) {
                        "No reliable word timings"
                    }
                    val file = AtomicFile(resultFile(app, id, lyrics))
                    val output = file.startWrite()
                    try {
                        output.write(timed.toString().toByteArray())
                        file.finishWrite(output)
                    } catch (failure: Exception) {
                        file.failWrite(output)
                        throw failure
                    }
                }
                report(if (canceled) "Canceled" else "Completed")
            } catch (_: Exception) {
                report(if (canceled) "Canceled" else "Could not generate word timing")
            } catch (_: OutOfMemoryError) {
                report("Not enough memory for word timing")
            } finally {
                temporary?.delete()
                running = false
            }
        }
        return true
    }

    private fun fetchAudio(id: String, file: File) {
        val address = requireNotNull(NewPipeAudioResolver.resolve(id))
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        try {
            check(connection.responseCode == 200) { "Audio fetch failed" }
            connection.inputStream.use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var total = 0L
                    while (!canceled) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        check(total <= 128L * 1024 * 1024) { "Audio exceeds analysis limit" }
                        output.write(buffer, 0, count)
                    }
                    if (canceled) throw java.util.concurrent.CancellationException()
                    val expected = connection.contentLengthLong
                    check(total > 0 && (expected < 0 || total == expected)) { "Incomplete audio" }
                }
            }
        } finally {
            connection.disconnect()
        }
    }
}
