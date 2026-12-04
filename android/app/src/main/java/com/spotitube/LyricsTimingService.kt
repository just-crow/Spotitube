package com.spotitube

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONObject

class LyricsTimingService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val update = object : Runnable {
        override fun run() {
            if (!LyricsTimingJobs.isRunning()) {
                stopSelf()
                return
            }
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification())
            handler.postDelayed(this, 1000)
        }
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Lyrics processing", NotificationManager.IMPORTANCE_LOW))
        }
        startForeground(NOTIFICATION, notification())
        if (intent?.action == CANCEL) LyricsTimingJobs.cancel()
        handler.removeCallbacks(update)
        handler.post(update)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(update)
        super.onDestroy()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        LyricsTimingJobs.cancel()
        stopSelf(startId)
    }

    private fun notification(): Notification {
        val cancel = PendingIntent.getService(this, 0, Intent(this, LyricsTimingService::class.java).setAction(CANCEL),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val status = JSONObject(LyricsTimingJobs.snapshot())
        val stage = status.optString("stage", "Preparing")
        val percent = (status.optDouble("progress", 0.0) * 100).toInt().coerceIn(0, 100)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return builder.setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Generating word timing")
            .setContentText(stage)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, percent, percent == 0)
            .addAction(Notification.Action.Builder(null, "Cancel", cancel).build())
            .build()
    }

    private companion object {
        const val CHANNEL = "lyrics-timing"
        const val CANCEL = "com.spotitube.CANCEL_LYRICS_TIMING"
        const val NOTIFICATION = 418
    }
}
