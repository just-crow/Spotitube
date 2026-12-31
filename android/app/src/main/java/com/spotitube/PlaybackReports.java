package com.spotitube;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class PlaybackReports {
    private static final int LIMIT = 64;
    private static final long MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000;

    private PlaybackReports() {}

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("playback_reports", Context.MODE_PRIVATE);
    }

    static synchronized void configure(Context context, boolean send) {
        if (send) store(context).edit().putBoolean("enabled", true).apply();
        else store(context).edit().clear().apply();
    }

    private static JSONArray read(Context context) {
        JSONArray current = new JSONArray();
        try {
            JSONArray saved = new JSONArray(store(context).getString("pending", "[]"));
            long cutoff = System.currentTimeMillis() - MAX_AGE_MS;
            for (int i = 0; i < saved.length(); i++) {
                JSONObject row = saved.getJSONObject(i);
                if (row.getLong("occurred_ms") >= cutoff) current.put(row);
            }
        } catch (JSONException ignored) {}
        return current;
    }

    static synchronized void add(Context context, int errorCode, int status, String stage,
            String connection, Long age, int retries, String outcome, long occurredAt) {
        if (!store(context).getBoolean("enabled", false)) return;
        JSONArray pending = read(context);
        try {
            if (pending.length() >= LIMIT) pending.remove(0);
            pending.put(new JSONObject()
                .put("id", java.util.UUID.randomUUID().toString())
                .put("occurred_ms", occurredAt)
                .put("app_version", BuildConfig.VERSION_CODE)
                .put("android_api", android.os.Build.VERSION.SDK_INT)
                .put("error_code", errorCode)
                .put("http_status", status == 0 ? JSONObject.NULL : status)
                .put("stage", stage)
                .put("connection", connection)
                .put("stream_age_ms", age == null ? JSONObject.NULL : Math.min(age, 18_000_000L))
                .put("retries", retries)
                .put("outcome", outcome));
            store(context).edit().putString("pending", pending.toString()).apply();
        } catch (JSONException ignored) {}
    }

    static synchronized String pending(Context context) {
        return store(context).getBoolean("enabled", false) ? read(context).toString() : "[]";
    }

    static synchronized void acknowledge(Context context, String id) {
        JSONArray pending = read(context);
        for (int i = 0; i < pending.length(); i++) {
            if (id.equals(pending.optJSONObject(i).optString("id"))) {
                pending.remove(i);
                store(context).edit().putString("pending", pending.toString()).apply();
                return;
            }
        }
    }
}
