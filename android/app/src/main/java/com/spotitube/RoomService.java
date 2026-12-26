package com.spotitube;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Keeps the app process important while a Listen Together room is active.
 * Without a foreground service, minimizing the app puts the WebView process
 * in the cached state: timers freeze, the realtime heartbeat starves, the
 * server drops the channel, and the room vanishes for everyone (the host
 * looks gone, so joiners are told the room does not exist). This service
 * carries no room logic — it only stops the OS from suspending the process;
 * the JS transport still owns the socket. NOT_STICKY so a killed process
 * does not resurrect an orphaned notification service without its WebView.
 */
public final class RoomService extends Service {
    private static final String CHANNEL = "room";
    private static final int NOTIFICATION = 53;

    public static void command(Context context, boolean active, String code) {
        try {
            Intent intent = new Intent(context, RoomService.class)
                .putExtra("code", code != null ? code : "");
            if (active) context.startForegroundService(intent);
            else context.stopService(intent);
        } catch (Exception ignored) {
            // Background FGS-start restrictions etc.: best-effort keep-alive.
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(
            new NotificationChannel(CHANNEL, "Listen together", NotificationManager.IMPORTANCE_LOW));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String code = intent != null ? intent.getStringExtra("code") : "";
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .setContentTitle("Spotitube — listening together")
            .setContentText(code != null && !code.isEmpty() ? "Room " + code + " stays connected while minimized" : "Room stays connected while minimized")
            .setContentIntent(open)
            .setOngoing(true)
            .build();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION, notification);
        }
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onDestroy() {
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
