package com.spotitube

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import android.util.AtomicFile
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

internal object LyricsTimingJobs {
    private val executor = Executors.newSingleThreadExecutor()
    @Volatile private var running = false
    @Volatile private var canceled = false
    @Volatile private var status = "{}"

    fun isRunning(): Boolean = running
    @JvmStatic fun storage(context: Context): String {
        val files = context.noBackupFilesDir.listFiles().orEmpty()
        return JSONObject().put("modelBytes", LyricsModelStore.installed(context)?.length() ?: 0)
            .put("timingBytes", files.filter { it.name.startsWith("lyrics-timing-") }.sumOf { it.length() })
            .put("active", running).toString()
    }

    @JvmStatic @Synchronized
    fun remove(context: Context, model: Boolean): Boolean {
        if (running) return false
        if (model) return LyricsModelStore.remove(context)
        return context.noBackupFilesDir.listFiles().orEmpty()
            .filter { it.name.startsWith("lyrics-timing-") }
            .map { it.delete() }.all { it }
    }

    @JvmStatic fun snapshot(): String = status
    @JvmStatic fun cancel() { canceled = true }
    @JvmStatic fun installed(context: Context): Boolean = LyricsModelStore.installed(context) != null

    private fun resultFile(context: Context, id: String, lyrics: String, offset: Double): File {
        // Zero offsets keep the v2 key so existing timings stay valid; a correction is
        // part of the key so each offset gets its own alignment.
        val shift = Math.round(offset * 1000) / 1000.0
        val suffix = if (shift == 0.0) "" else String.format(Locale.US, "%.3f", shift) + "\n"
        val key = MessageDigest.getInstance("SHA-256").digest((id + "\n" + suffix + lyrics).toByteArray())
            .joinToString("") { "%02x".format(it) }
        // v2: romanization and partial alignment changed the timing format.
        return File(context.noBackupFilesDir, "lyrics-timing-2-" + key + ".json")
    }

    @JvmStatic fun request(context: Context, id: String, lyrics: String, offset: Double): String =
        resultFile(context, id, lyrics, offset).name

    @JvmStatic fun result(context: Context, id: String, lyrics: String, offset: Double): String =
        runCatching { AtomicFile(resultFile(context, id, lyrics, offset)).readFully().decodeToString() }.getOrDefault("")

    @JvmStatic fun downloadModel(context: Context): Boolean = startJob(context, null, "", 0.0)

    @JvmStatic
    fun start(context: Context, id: String, lyrics: String, offset: Double): Boolean {
        if (!id.matches(Regex("[A-Za-z0-9_-]{11}")) || lyrics.length > 200_000 ||
            !offset.isFinite() || kotlin.math.abs(offset) > 30) return false
        return startJob(context, id, lyrics, offset)
    }

    @Synchronized
    private fun startJob(context: Context, id: String?, lyrics: String, offset: Double): Boolean {
        if (running) return false
        running = true
        canceled = false
        val app = context.applicationContext
        val request = if (id == null) "model" else resultFile(app, id, lyrics, offset).name
        fun report(stage: String, progress: Double = 0.0) {
            status = JSONObject().put("id", id).put("request", request).put("stage", stage).put("progress", progress).toString()
        }
        report("Preparing")
        try {
            ContextCompat.startForegroundService(app, Intent(app, LyricsTimingService::class.java))
        } catch (_: RuntimeException) {
            running = false
            report("Open Spotitube to generate word timing")
            return false
        }
        executor.execute {
            var temporary: File? = null
            try {
                val model = LyricsModelStore.install(app, { canceled }) {
                    report("Downloading model", it.toDouble() / LyricsModelStore.SIZE)
                }
                if (id == null || canceled) {
                    report(if (canceled) "Canceled" else "Model installed")
                    return@execute
                }
                val lines = JSONArray(lyrics)
                val memory = ActivityManager.MemoryInfo()
                app.getSystemService(ActivityManager::class.java).getMemoryInfo(memory)
                if (memory.availMem < LyricsModelStore.SIZE * 2) {
                    report("Not enough free memory for the lyrics model")
                    return@execute
                }
                val audio = OfflineStore.fileFor(app, id) ?: File.createTempFile("lyrics-", ".audio", app.cacheDir).also {
                    temporary = it
                    report("Fetching audio")
                    fetchAudio(id, it)
                }
                report("Aligning lyrics")
                val power = app.getSystemService(PowerManager::class.java)
                var alignmentProgress = 0.0
                val timed = LyricsWordTiming.generate(audio, model, lines, offset, { canceled }, {
                    var waited = false
                    while (!canceled && (PlaybackService.isPlaybackBuffering() ||
                            (Build.VERSION.SDK_INT >= 29 && power.currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE))) {
                        waited = true
                        report("Waiting to resume analysis", alignmentProgress)
                        Thread.sleep(500)
                    }
                    if (waited) report("Aligning lyrics", alignmentProgress)
                }) { seconds ->
                    val duration = lines.optJSONObject(lines.length() - 1)?.optDouble("time", 0.0) ?: 0.0
                    alignmentProgress = if (duration > 0) (seconds / duration).coerceIn(0.0, 1.0) else 0.0
                    report("Aligning lyrics", alignmentProgress)
                }
                if (!canceled) {
                    if ((0 until timed.length()).none { timed.getJSONObject(it).has("words") }) {
                        report("No reliable word timings found. Try a different lyrics match.")
                        return@execute
                    }
                    val file = AtomicFile(resultFile(app, id, lyrics, offset))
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
            } catch (failure: Exception) {
                report(when {
                    canceled -> "Canceled"
                    failure.message == LyricsModelStore.NOT_ENOUGH_SPACE -> LyricsModelStore.NOT_ENOUGH_SPACE
                    !installed(app) -> "Model download failed. Try again."
                    else -> "Could not generate word timing"
                })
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
