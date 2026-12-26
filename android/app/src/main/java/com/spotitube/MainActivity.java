package com.spotitube;

import android.app.Activity;
import android.content.ComponentName;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.*;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String HOST = "spotitube.local";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private ListenableFuture<MediaController> connection;
    private MediaController controller;
    private WebView web;
    private AppUpdates updates;
    private boolean resumed;
    private int boostedVolume = 100;
    private static final int MUSIC = android.media.AudioManager.STREAM_MUSIC;
    private final Object queueLock = new Object();
    private final java.util.List<QueueItem> queueMeta = new java.util.ArrayList<>();
    private volatile int currentQueueIndex = 0;
    private boolean wantsPlayback;
    private float desiredRate = 1f;
    private volatile boolean notificationRequested;
    private volatile long startPositionMs = 0;
    private int resolveGeneration = 0;
    private volatile long resolveStartedAt = 0;
    private volatile long lastPrepareMs = 0;
    private String cachedSourceKey = "";
    private String cachedSource = "online";
    private String currentSource() {
        String key;
        synchronized (queueLock) {
            if (currentQueueIndex < 0 || currentQueueIndex >= queueMeta.size()) return "online";
            key = queueMeta.get(currentQueueIndex).key;
        }
        if (key.equals(cachedSourceKey)) return cachedSource;
        String id;
        synchronized (queueLock) { id = queueMeta.get(currentQueueIndex).id; }
        String source = "online";
        try {
            if (LocalMusicStore.uriForVideo(this, id) != null) source = "local";
            else if (OfflineStore.fileFor(this, id) != null) source = "offline";
        } catch (Exception ignored) {}
        cachedSourceKey = key;
        cachedSource = source;
        return source;
    }
    private final java.util.Set<String> retryIds = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private boolean retryInFlight;
    private final ExecutorService queuePool = Executors.newFixedThreadPool(6);
    private int repeatModeValue = 0; // 0 off, 1 all, 2 one

    private static final class QueueItem {
        final String id, title, artist, key;
        QueueItem(String id, String title, String artist, String key) {
            this.id = id;
            this.title = title;
            this.artist = artist == null ? "" : artist;
            this.key = key == null || key.isEmpty() ? id + System.nanoTime() : key;
        }
        static QueueItem fromJson(JSONObject json) {
            return new QueueItem(json.optString("id"), json.optString("title"),
                json.optString("author_name", json.optString("artist")), json.optString("key"));
        }
    }

    private static MediaItem buildMediaItem(String key, String uri, String title, String artist) {
        return new MediaItem.Builder().setUri(uri).setMediaId(key)
            .setMediaMetadata(new MediaMetadata.Builder().setTitle(title).setArtist(artist).build())
            .build();
    }

    private android.media.AudioManager audioManager() {
        return (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
    }

    private void applyBoostVolume(int percent) {
        boostedVolume = percent;
        PlaybackService.setBoost(percent > 100 ? (int)Math.round(2000 * Math.log10(percent / 100.0)) : 0);
    }

    @Override public boolean dispatchKeyEvent(android.view.KeyEvent event) {
        int key = event.getKeyCode();
        boolean up = key == android.view.KeyEvent.KEYCODE_VOLUME_UP;
        if (!up && key != android.view.KeyEvent.KEYCODE_VOLUME_DOWN) return super.dispatchKeyEvent(event);
        if (event.getAction() == android.view.KeyEvent.ACTION_DOWN && controller != null) {
            var audio = audioManager();
            if (audio.getStreamVolume(MUSIC) < audio.getStreamMaxVolume(MUSIC) && boostedVolume > 100) applyBoostVolume(100);
            if ((up && audio.getStreamVolume(MUSIC) == audio.getStreamMaxVolume(MUSIC)) || (!up && boostedVolume > 100)) {
                applyBoostVolume(up ? Math.min(300, boostedVolume + 10) : Math.max(100, boostedVolume - 10));
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private volatile String snapshot = "{}";
    private int positionVersion;
    private String error = "";
    private volatile boolean resolving;
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
    private String currentKey() {
        synchronized (queueLock) {
            if (currentQueueIndex < 0 || currentQueueIndex >= queueMeta.size()) return "";
            return queueMeta.get(currentQueueIndex).key;
        }
    }
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            try {
                JSONObject state = new JSONObject();
                if (controller != null) {
                    state.put("playing", controller.isPlaying());
                    state.put("time", controller.getCurrentPosition() / 1000.0);
                    state.put("duration", Math.max(0, controller.getDuration()) / 1000.0);
                    state.put("ended", controller.getPlaybackState() == Player.STATE_ENDED);
                }
                var audio = audioManager();
                int system = audio.getStreamVolume(MUSIC);
                int max = audio.getStreamMaxVolume(MUSIC);
                if (system < max && boostedVolume > 100) applyBoostVolume(100);
                state.put("volume", boostedVolume > 100 ? boostedVolume : Math.round(100f * system / Math.max(1, max)));
                state.put("key", currentKey());
                state.put("positionVersion", positionVersion);
                state.put("error", error);
                state.put("loading", resolving || (controller != null && controller.getPlaybackState() == Player.STATE_BUFFERING));
                state.put("buffered", controller == null ? 0 : controller.getBufferedPosition() / 1000.0);
                state.put("preparing", resolving);
                state.put("transferBps", PlaybackService.estimatedBps());
                state.put("interruptions", PlaybackService.bufferInterruptions());
                state.put("prepareMs", lastPrepareMs);
                state.put("nextStatus", resolving ? "preparing" : (controller != null && controller.hasNextMediaItem()) ? "prepared" : "idle");
                state.put("source", currentSource());
                if (!PlaybackService.formatLabel().isEmpty()) state.put("format", PlaybackService.formatLabel());
                synchronized (queueLock) {
                    state.put("index", currentQueueIndex);
                    state.put("count", queueMeta.size());
                }
                state.put("version", BuildConfig.VERSION_NAME);
                state.put("editableQueue", true);
                state.put("sampledAt", android.os.SystemClock.elapsedRealtime());
                snapshot = state.toString();
            } catch (Exception ignored) {}
            handler.postDelayed(this, 100);
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            JSONArray jobs = new JSONArray(DownloadService.snapshot(this));
            for (int i = 0; i < jobs.length(); i++) {
                String status = jobs.getJSONObject(i).optString("status");
                if (java.util.Arrays.asList("queued", "preparing", "downloading").contains(status)) {
                    startForegroundService(new android.content.Intent(this, DownloadService.class));
                    break;
                }
            }
        } catch (Exception ignored) {}
        updates = new AppUpdates(this);
        setVolumeControlStream(android.media.AudioManager.STREAM_MUSIC);
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(0xff121212);
        web.setWebChromeClient(new android.webkit.WebChromeClient());
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setSupportZoom(false);
        web.getSettings().setBuiltInZoomControls(false);
        web.getSettings().setDisplayZoomControls(false);
        web.getSettings().setUseWideViewPort(true);
        web.getSettings().setLoadWithOverviewMode(false);
        // Keep the renderer important even when the activity is backgrounded
        // (minimized), so the system is far less likely to freeze/kill its
        // timers and sockets mid-room. waivedWhenForegrounded=false: the
        // priority is not waived just because the app is in the foreground.
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "SpotitubeAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!HOST.equals(request.getUrl().getHost())) {
                    if (request.isForMainFrame() && "https".equals(request.getUrl().getScheme())) {
                        try { startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, request.getUrl())); }
                        catch (android.content.ActivityNotFoundException ignored) {}
                    }
                    return true;
                }
                return false;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String path = request.getUrl().getPath();
                String host = request.getUrl().getHost();
                if ("https".equals(request.getUrl().getScheme()) && ("i.ytimg.com".equals(host) || "img.youtube.com".equals(host)) && path != null && path.startsWith("/vi/")) return null;
                // Only the bundled app is served over spotitube.local. Everything
                // else (lyrics, thumbnails) must reach the real network.
                if (!HOST.equals(host)) return null;
                if (path == null) return new WebResourceResponse("text/plain", "UTF-8", null);
                if (path.equals("/")) path = "/index.html";
                if (!path.matches("/(?:index[.]html|assets/[A-Za-z0-9_.-]+)"))
                    return new WebResourceResponse("text/plain", "UTF-8", null);
                String mime = path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
                try { return new WebResourceResponse(mime, "UTF-8", getAssets().open("web" + path)); }
                catch (java.io.IOException ignored) { return new WebResourceResponse("text/plain", "UTF-8", null); }
            }
        });
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.setBackgroundColor(0xff080808);
        root.addView(web, new android.widget.FrameLayout.LayoutParams(-1, -1));
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            androidx.core.graphics.Insets safe = insets.getInsets(
                androidx.core.view.WindowInsetsCompat.Type.systemBars()
                    | androidx.core.view.WindowInsetsCompat.Type.displayCutout()
                    | androidx.core.view.WindowInsetsCompat.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return androidx.core.view.WindowInsetsCompat.CONSUMED;
        });
        setContentView(root);
        androidx.core.view.ViewCompat.requestApplyInsets(root);
        connection = new MediaController.Builder(this, new SessionToken(this, new ComponentName(this, PlaybackService.class))).buildAsync();
        connection.addListener(() -> {
            if (isDestroyed()) return;
            try {
                controller = connection.get();
                controller.setPlaybackSpeed(desiredRate);
                controller.addListener(new Player.Listener() {
                    @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
                        positionVersion++;
                    }
                    @Override public void onPlayerError(androidx.media3.common.PlaybackException failure) {
                        android.util.Log.w("SpotPlayer", "Playback error " + failure.getErrorCodeName(), failure);
                        // IO errors (incl. ERROR_CODE_IO_BAD_HTTP_STATUS, where the
                        // resolved googlevideo address itself was rejected with
                        // 403/429) need a fresh address, not a prepare() retry of
                        // the same one: re-resolve once via retryCurrent().
                        if (failure.errorCode >= 2000 && failure.errorCode < 3000) {
                            if (!retryInFlight) retryCurrent();
                            resolving = true;
                        } else {
                            error = "Playback failed. " + failure.getErrorCodeName();
                            resolving = false;
                        }
                    }
                    @Override public void onPlaybackStateChanged(int state) {
                        if (state == Player.STATE_READY) {
                            error = "";
                            if (resolveStartedAt > 0) {
                                lastPrepareMs = android.os.SystemClock.elapsedRealtime() - resolveStartedAt;
                                resolveStartedAt = 0;
                            }
                        }
                    }
                    @Override public void onMediaItemTransition(MediaItem item, int reason) {
                        if (item == null) return;
                        String key = item.mediaId;
                        synchronized (queueLock) {
                            for (int i = 0; i < queueMeta.size(); i++) {
                                if (queueMeta.get(i).key.equals(key)) { currentQueueIndex = i; break; }
                            }
                        }
                        resolving = false;
                        if (queueMeta.size() > 200) handler.post(() -> {
                            if (controller == null || !key.equals(currentKey())) return;
                            int cursor = currentQueueIndex - windowFrom;
                            if ((cursor < 12 && windowFrom > 0) ||
                                    (cursor > 165 && windowFrom + 200 < queueMeta.size())) updateWindow(false);
                            if (repeatModeValue == 1 && currentQueueIndex == queueMeta.size()-1 && windowFrom > 0
                                    && controller.getMediaItemCount() == 200) {
                                QueueItem first = queueMeta.get(0);
                                controller.addMediaItem(buildMediaItem(first.key, "spotitube-stream://" + first.id, first.title, first.artist));
                            }
                        });
                    }
                });
                web.loadUrl("https://" + HOST + "/");
            } catch (Exception failure) { web.loadData("Unable to start Spotitube playback.", "text/plain", "UTF-8"); }
        }, this::runOnUiThread);
        handler.post(poll);
    }

    private int indexOfKey(String key) {
        for (int i = 0; i < queueMeta.size(); i++) if (queueMeta.get(i).key.equals(key)) return i;
        return -1;
    }

    private void editQueue(String key, int direction) {
        runOnUiThread(() -> {
            synchronized(queueLock) {
                int index = indexOfKey(key);
                if(index <= currentQueueIndex) return;
                int target = index + direction;
                if(target <= currentQueueIndex || target >= queueMeta.size()) return;
                QueueItem row = queueMeta.remove(index);
                if(direction != 0) queueMeta.add(target, row);
                updateWindow(false);
            }
        });
    }

    private void applyRepeat() {
        if (controller == null) return;
        controller.setRepeatMode(repeatModeValue == 2 ? Player.REPEAT_MODE_ONE
            : repeatModeValue == 1 ? Player.REPEAT_MODE_ALL : Player.REPEAT_MODE_OFF);
    }

    /** A stream URL can go stale mid-queue; re-resolve the current track once before giving up. */
    private void retryCurrent() {
        final int index;
        final String id;
        final String key;
        final String title;
        final String artist;
        final int gen = resolveGeneration;
        synchronized (queueLock) {
            if (currentQueueIndex < 0 || currentQueueIndex >= queueMeta.size()) { error = "Playback failed. Tap Retry or Next song."; resolving = false; return; }
            QueueItem item = queueMeta.get(currentQueueIndex);
            if (!retryIds.add(item.key)) {
                error = "Playback failed. The server rejected this stream. Tap Retry or Next song.";
                resolving = false;
                retryInFlight = false;
                return;
            }
            retryInFlight = true;
            resolving = true;
            index = currentQueueIndex;
            id = item.id;
            key = item.key;
            title = item.title;
            artist = item.artist;
        }
        // The retry exists because the old address failed; never hand it back.
        NewPipeAudioResolver.invalidate(id);
        queuePool.execute(() -> {
            MediaItem media = null;
            try {
                String localUri = LocalMusicStore.uriForVideo(this, id);
                File offline = LocalMusicStore.uriForVideo(this, id) == null ? OfflineStore.fileFor(this, id) : null;
                if (localUri != null) media = buildMediaItem(key, localUri, title, artist);
                else if (offline != null) media = buildMediaItem(key, offline.toURI().toString(), title, artist);
                else media = buildMediaItem(key, NewPipeAudioResolver.resolve(id), title, artist);
            } catch (Exception failure) {
                android.util.Log.w("SpotQueue", "Retry failed for " + id, failure);
            }
            MediaItem fresh = media;
            runOnUiThread(() -> {
                retryInFlight = false;
                if (controller == null || gen != resolveGeneration) return;
                synchronized (queueLock) {
                    if (!key.equals(currentKey())) return;
                }
                int window;
                synchronized (queueLock) { window = currentQueueIndex - windowFrom; }
                if (fresh == null) {
                    error = "Playback failed. The server rejected this stream. Tap Retry or Next song.";
                    resolving = false;
                    return;
                }
                try {
                    if (window >= 0 && controller.getMediaItemCount() > window) {
                        controller.replaceMediaItem(window, fresh);
                        controller.prepare();
                        controller.setPlayWhenReady(wantsPlayback);
                        error = "";
                    }
                    resolving = false;
                } catch (Exception failure) {
                    android.util.Log.w("SpotQueue", "Retry swap failed", failure);
                    error = "Playback failed. The server rejected this stream. Tap Retry or Next song.";
                    resolving = false;
                }
            });
        });
    }

    // Keep full entry identity in queueMeta but bound the Media3 timeline.
    // Editing only the items either side of the playing item preserves the decoder,
    // current position, pause intent and the already prepared next item.
    private int windowFrom;
    private void updateWindow(boolean initial) {
        if (controller == null || queueMeta.isEmpty()) return;
        int at = currentQueueIndex;
        int total = queueMeta.size();
        int from = Math.max(0, Math.min(at - 50, total - 200));
        int end = Math.min(total, from + 200);
        java.util.List<MediaItem> window = new java.util.ArrayList<>();
        for (int i = from; i < end; i++) {
            QueueItem item = queueMeta.get(i);
            window.add(buildMediaItem(item.key, "spotitube-stream://" + item.id, item.title, item.artist));
        }
        windowFrom = from;
        int cursor = at - from;
        if (initial) {
            controller.setMediaItems(window, cursor, startPositionMs);
            startPositionMs = 0;
            controller.prepare();
            controller.setPlayWhenReady(wantsPlayback);
        } else {
            int before = controller.getCurrentMediaItemIndex();
            int i = 1;
            while (cursor+i < window.size() && before+i < controller.getMediaItemCount()
                    && controller.getMediaItemAt(before+i).mediaId.equals(window.get(cursor+i).mediaId)) i++;
            if (cursor+i != window.size() || before+i != controller.getMediaItemCount())
                controller.replaceMediaItems(before+i, controller.getMediaItemCount(), window.subList(cursor+i, window.size()));
            if (before != cursor) controller.replaceMediaItems(0, before, window.subList(0, cursor));
        }
        resolving = false;
        applyRepeat();
    }

    private final class Bridge {
        @JavascriptInterface public void updateQueue(String json, String current) {
            java.util.List<QueueItem> items = new java.util.ArrayList<>();
            int found = -1;
            try {
                JSONArray array = new JSONArray(json);
                for (int i = 0; i < array.length(); i++) {
                    QueueItem item = QueueItem.fromJson(array.getJSONObject(i));
                    if (item.id == null || !item.id.matches("[A-Za-z0-9_-]{11}")) return;
                    if (item.key.equals(current)) found = i;
                    items.add(item);
                }
            } catch (Exception invalid) { return; }
            if (found < 0) return;
            final int index = found;
            runOnUiThread(() -> {
                if (controller == null || controller.getCurrentMediaItem() == null
                    || !controller.getCurrentMediaItem().mediaId.equals(current)) return;
                synchronized(queueLock) {
                    queueMeta.clear();
                    queueMeta.addAll(items);
                    currentQueueIndex = index;
                    updateWindow(false);
                }
            });
        }

        @JavascriptInterface public void playQueue(String json, int startIndex, long startPositionMsParam) {
            runOnUiThread(() -> {
                java.util.List<QueueItem> items = new java.util.ArrayList<>();
                try {
                    JSONArray array = new JSONArray(json);
                    for (int i = 0; i < array.length(); i++) {
                        QueueItem item = QueueItem.fromJson(array.getJSONObject(i));
                        if (item.id != null && item.id.matches("[A-Za-z0-9_-]{11}")) items.add(item);
                    }
                } catch (Exception ignored) {}
                if (items.isEmpty() || controller == null) return;
                int base = Math.max(0, Math.min(items.size() - 1, startIndex));
                resolveGeneration++;
                retryInFlight = false;
                synchronized (queueLock) {
                    queueMeta.clear();
                    queueMeta.addAll(items);
                    retryIds.clear();
                    currentQueueIndex = base;
                }
                startPositionMs = Math.max(0, startPositionMsParam);
                resolving = true;
                resolveStartedAt = android.os.SystemClock.elapsedRealtime();
                wantsPlayback = true;
                error = "";
                controller.stop();
                controller.clearMediaItems();
                updateWindow(true);
            });
        }

        @JavascriptInterface public void enqueue(String json) {
            runOnUiThread(() -> {
                java.util.List<QueueItem> items = new java.util.ArrayList<>();
                try {
                    JSONArray array = new JSONArray(json);
                    for (int i = 0; i < array.length(); i++) {
                        QueueItem item = QueueItem.fromJson(array.getJSONObject(i));
                        if (item.id != null && item.id.matches("[A-Za-z0-9_-]{11}")) items.add(item);
                    }
                } catch (Exception ignored) {}
                synchronized(queueLock) { queueMeta.addAll(items); }
                updateWindow(false);
            });
        }
        @JavascriptInterface public void setRepeat(int mode) {
            runOnUiThread(() -> {
                repeatModeValue = mode == 2 ? 2 : mode == 1 ? 1 : 0;
                applyRepeat();
            });
        }

        @JavascriptInterface public void setNormalize(boolean enabled) {
            PlaybackService.setNormalize(enabled);
        }

        /** Bass/mid/treble gains in millibels (-1200..1200). */
        @JavascriptInterface public void setEqualizer(float bassMb, float midMb, float trebleMb) {
            PlaybackService.setEqualizer(
                Math.round(Math.max(-1200, Math.min(1200, bassMb))),
                Math.round(Math.max(-1200, Math.min(1200, midMb))),
                Math.round(Math.max(-1200, Math.min(1200, trebleMb))));
        }

        @JavascriptInterface public void artist(String url, int request) {
            if (url == null || url.length() > 300
                || !(url.startsWith("https://www.youtube.com/") || url.startsWith("https://m.youtube.com/")
                     || url.startsWith("https://music.youtube.com/"))) return;
            worker.execute(() -> {
                String payload;
                try { payload = NewPipeAudioResolver.artist(url); }
                catch (Exception failure) { android.util.Log.w("SpotArtist", "Artist load failed", failure); payload = "null"; }
                String finalPayload = payload;
                runOnUiThread(() -> {
                    if (!isDestroyed()) web.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('spotitube-artist',{detail:{request:"
                            + request + ",artist:" + finalPayload + "}}))", null);
                });
            });
        }

        @JavascriptInterface public void radio(String id, int request, boolean musicOnly) {
            if (!id.matches("[A-Za-z0-9_-]{11}")) return;
            worker.execute(() -> {
                String result;
                try { result = musicOnly ? NewPipeAudioResolver.musicRadio(id) : NewPipeAudioResolver.radio(id); }
                catch (Exception failure) { android.util.Log.w("SpotRadio", "Radio failed", failure); result = "[]"; }
                String payload = result;
                runOnUiThread(() -> {
                    if (!isDestroyed()) web.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('spotitube-radio',{detail:{request:"
                            + request + ",videos:" + payload + "}}))", null);
                });
            });
        }
        @JavascriptInterface public void spotifyPlaylist(String id, int request) {
            if (!id.matches("[A-Za-z0-9]{22}")) return;
            worker.execute(() -> {
                String result = null;
                HttpURLConnection connection = null;
                try {
                    connection = (HttpURLConnection) new URL("https://open.spotify.com/embed/playlist/" + id).openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(10000);
                    connection.setReadTimeout(10000);
                    if (connection.getResponseCode() == 200) {
                        try (InputStream input = connection.getInputStream();
                             java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream()) {
                            byte[] buffer = new byte[8192];
                            int count;
                            while ((count = input.read(buffer)) != -1) {
                                if (output.size() + count > 4 * 1024 * 1024) throw new java.io.IOException("Playlist response too large");
                                output.write(buffer, 0, count);
                            }
                            result = output.toString("UTF-8");
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    if (connection != null) connection.disconnect();
                }
                String payload = result == null ? "null" : JSONObject.quote(result).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
                runOnUiThread(() -> {
                    if (!isDestroyed()) web.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('spotitube-spotify',{detail:{request:"
                            + request + ",html:" + payload + "}}))", null);
                });
            });
        }
        @JavascriptInterface public void importPlaylist(String id) {
            if (!id.matches("[A-Za-z0-9_-]{1,128}")) return;
            worker.execute(() -> {
                String result;
                try { result = NewPipeAudioResolver.playlist(id); }
                catch (Exception failure) { result = "null"; }
                String payload = result;
                runOnUiThread(() -> {
                    if (!isDestroyed()) web.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('spotitube-playlist',{detail:{id:"
                            + JSONObject.quote(id) + ",playlist:" + payload + "}}))", null);
                });
            });
        }
        @JavascriptInterface public void editQueue(String key, int direction) {
            if (key == null || key.length() > 64) return;
            MainActivity.this.editQueue(key, direction);
        }

        @JavascriptInterface public String lyricsTimingStorage() { return LyricsTimingJobs.storage(MainActivity.this); }
        @JavascriptInterface public boolean removeLyricsTimingStorage(boolean model) { return LyricsTimingJobs.remove(MainActivity.this, model); }
        @JavascriptInterface public boolean downloadLyricsModel() {
            return LyricsTimingJobs.downloadModel(MainActivity.this);
        }
        @JavascriptInterface public boolean lyricsModelInstalled() { return LyricsTimingJobs.installed(MainActivity.this); }
        @JavascriptInterface public boolean lyricsAudioDownloaded(String id) {
            return id.matches("[A-Za-z0-9_-]{11}") && OfflineStore.fileFor(MainActivity.this, id) != null;
        }
        @JavascriptInterface public boolean startLyricsTiming(String id, String lines, double offset) {
            boolean started = LyricsTimingJobs.start(MainActivity.this, id, lines, offset);
            if (started && android.os.Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() -> requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 74));
            }
            return started;
        }
        @JavascriptInterface public String lyricsTimingStatus() { return LyricsTimingJobs.snapshot(); }
        @JavascriptInterface public String lyricsTimingRequest(String id, String lines, double offset) { return LyricsTimingJobs.request(MainActivity.this, id, lines, offset); }
        @JavascriptInterface public String lyricsTimingResult(String id, String lines, double offset) { return LyricsTimingJobs.result(MainActivity.this, id, lines, offset); }
        @JavascriptInterface public void cancelLyricsTiming() { LyricsTimingJobs.cancel(); }

        @JavascriptInterface public String appVersion() { return BuildConfig.VERSION_NAME; }
        @JavascriptInterface public void checkUpdates() {
            runOnUiThread(() -> updates.checkNow());
        }

        @JavascriptInterface public String state() {
            try {
                JSONObject state = new JSONObject(snapshot);
                long sampledAt = state.optLong("sampledAt");
                state.remove("sampledAt");
                return state.put("sampleAgeMs",
                    Math.max(0, android.os.SystemClock.elapsedRealtime() - sampledAt)).toString();
            } catch (Exception ignored) { return snapshot; }
        }
        @JavascriptInterface public void control(String action, double value) {
            runOnUiThread(() -> {
                if (controller == null || isDestroyed()) return;
                switch (action) {
                    case "play":
                        wantsPlayback = true;
                        // If the playlist ended, restart the current item.
                        if (controller.getPlaybackState() == Player.STATE_ENDED) {
                            controller.seekTo(controller.getCurrentWindowIndex(), 0);
                        }
                        if (!resolving && controller.getMediaItemCount() > 0) controller.play();
                        break;
                    case "pause":
                        wantsPlayback = false;
                        controller.pause();
                        break;
                    case "retry":
                        wantsPlayback = true;
                        error = "";
                        // Re-resolve with a fresh address: prepare() alone would
                        // replay the same rejected URL (e.g. HTTP 403/429).
                        retryIds.clear();
                        if (!retryInFlight) retryCurrent();
                        break;
                    case "seek": controller.seekTo((long)(value * 1000)); break;
                    case "rate":
                        desiredRate = (float)(value >= 0.25 && value <= 4 ? value : 1);
                        controller.setPlaybackSpeed(desiredRate);
                        break;
                    case "next":
                        if (controller.hasNextMediaItem()) controller.seekToNextMediaItem();
                        break;
                    case "prev":
                        if (controller.getCurrentPosition() > 3000 || !controller.hasPreviousMediaItem()) {
                            controller.seekTo(0);
                        } else {
                            controller.seekToPreviousMediaItem();
                        }
                        break;
                    case "volume":
                        if (!Double.isFinite(value)) break;
                        int percent = (int)Math.round(Math.max(0, Math.min(300, value)));
                        var audio = audioManager();
                        audio.setStreamVolume(MUSIC, Math.round(Math.min(100, percent) * audio.getStreamMaxVolume(MUSIC) / 100f), 0);
                        applyBoostVolume(audio.getStreamVolume(MUSIC) == audio.getStreamMaxVolume(MUSIC) ? Math.max(100, percent) : 100);
                        break;
                }
            });
        }
        @JavascriptInterface public void search(String query, int request, boolean musicOnly) {
            if (query.isBlank() || query.length() > 120) return;
            worker.execute(() -> {
                String result;
                try {
                    try { result = NewPipeAudioResolver.search(query, musicOnly); }
                    catch (Exception first) { result = "[]"; }
                    if (!musicOnly && "[]".equals(result)) result = YouTubeAudioResolver.search(query);
                }
                catch (Exception failure) { android.util.Log.w("SpotSearch", "Search failed", failure); result = "null"; }
                String payload = result;
                runOnUiThread(() -> {
                    if (!isDestroyed()) web.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('spotitube-search',{detail:{request:"
                            + request + ",videos:" + payload + "}}))", null);
                });
            });
        }
        @JavascriptInterface public String metadata(String id) {
            if (!id.matches("[A-Za-z0-9_-]{11}")) return "";
            try {
                URL url = new URL("https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D" + id);
                java.net.URLConnection request = url.openConnection();
                request.setConnectTimeout(5000);
                request.setReadTimeout(5000);
                try (InputStream input = request.getInputStream();
                     java.util.Scanner scanner = new java.util.Scanner(input, "UTF-8").useDelimiter("\\A")) {
                    return scanner.hasNext() ? scanner.next() : "";
                }
            } catch (Exception failure) { return ""; }
        }

        @JavascriptInterface public void download(String id, String title, String artist, String thumb) {
            if (!notificationRequested && android.os.Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                notificationRequested = true;
                runOnUiThread(() -> requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 73));
            }
            if (id == null || !id.matches("[A-Za-z0-9_-]{11}")) return;
            File existing = OfflineStore.fileFor(MainActivity.this, id);
            if (existing != null) {
                dispatchDownload(id, "done", 1f, existing.length(), existing.length());
                return;
            }
            DownloadService.command(MainActivity.this, "enqueue", id, title, artist, thumb);
        }

        @JavascriptInterface public String downloadQueue() { return DownloadService.snapshot(MainActivity.this); }

        /** Foreground keep-alive while a Listen Together room is active (see RoomService). */
        @JavascriptInterface public void setRoomKeepAlive(boolean active, String code) {
            RoomService.command(MainActivity.this, active, code);
        }
        @JavascriptInterface public void cancelDownload(String id) {
            DownloadService.command(MainActivity.this, "cancel", id, "", "", "");
        }
        @JavascriptInterface public void retryDownload(String id) {
            DownloadService.command(MainActivity.this, "retry", id, "", "", "");
        }

        @JavascriptInterface public void deleteDownload(String id) {
            if (id == null || !id.matches("[A-Za-z0-9_-]{11}")) return;
            OfflineStore.remove(MainActivity.this, id);
            dispatchDownload(id, "removed", 0f, 0, 0);
        }

        @JavascriptInterface public String downloads() {
            try { return OfflineStore.list(MainActivity.this); }
            catch (Exception failure) { return "[]"; }
        }

        /** Local music (plan §5): SAF folder grant + indexed catalog snapshot. */
        @JavascriptInterface public void pickMusicFolder() {
            runOnUiThread(() -> {
                android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT_TREE);
                intent.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | android.content.Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try { startActivityForResult(intent, MUSIC_FOLDER_REQUEST); } catch (Exception ignored) {}
            });
        }
        @JavascriptInterface public String localMusic() { return LocalMusicStore.snapshotJson(MainActivity.this); }
        @JavascriptInterface public void scanLocalMusic() {
            queuePool.execute(() -> {
                LocalMusicStore.scan(MainActivity.this);
                notifyLocalMusicChanged();
            });
        }
        @JavascriptInterface public void removeMusicFolder(String folderUri) {
            if (folderUri == null) return;
            LocalMusicStore.removeFolder(MainActivity.this, folderUri);
            queuePool.execute(() -> {
                LocalMusicStore.scan(MainActivity.this);
                notifyLocalMusicChanged();
            });
        }
        @JavascriptInterface public void setLocalMatch(String localId, String videoId) {
            if (localId == null || !localId.matches("[A-Za-z0-9_-]{11}")) return;
            if (videoId != null && !videoId.isEmpty() && !videoId.matches("[A-Za-z0-9_-]{11}")) return;
            LocalMusicStore.setMatch(MainActivity.this, localId, videoId == null || videoId.isEmpty() ? null : videoId);
        }
        @JavascriptInterface public void setAdaptiveBuffering(boolean enabled) {
            PlaybackService.setAdaptiveEnabled(enabled);
        }
        /** Playback preferences from Settings: adaptive buffering/preparation, mobile data, battery saver, prefer local. */
        @JavascriptInterface public void setPlaybackPreferences(String json) {
            try {
                JSONObject prefs = new JSONObject(json);
                PlaybackService.setPlaybackPreferences(
                    prefs.optBoolean("adaptiveBuffering", true),
                    prefs.optBoolean("adaptivePreparation", true),
                    prefs.optBoolean("reduceMobileData", true),
                    prefs.optBoolean("batterySaverAware", true),
                    prefs.optBoolean("preferLocal", true));
            } catch (Exception ignored) {}
        }
        /**
         * Automatic Smart Cache request. The plan restricts automatic caching to
         * authorized/personal sources and forbids caching YouTube streams; local
         * recordings play in place from their folder without duplication, so
         * there is currently no eligible remote source. Kept as a no-op instead
         * of downloading streams automatically.
         */
        @JavascriptInterface public void cacheAudio(String id, String title, String artist, String thumb) { }
        @JavascriptInterface public String smartCacheStatus() { return OfflineStore.smartCacheStatus(MainActivity.this); }
        @JavascriptInterface public String enforceSmartCache(long limitBytes, String scoresJson, long minFreeBytes) {
            java.util.Map<String, Double> scores = new java.util.HashMap<>();
            try {
                JSONObject parsed = new JSONObject(scoresJson);
                for (java.util.Iterator<String> keys = parsed.keys(); keys.hasNext();) {
                    String id = keys.next();
                    scores.put(id, parsed.optDouble(id, 0));
                }
            } catch (Exception ignored) {}
            OfflineStore.enforceSmartCache(MainActivity.this, Math.max(0, limitBytes), Math.max(0, minFreeBytes), scores);
            return OfflineStore.smartCacheStatus(MainActivity.this);
        }
        @JavascriptInterface public int clearSmartCache() { return OfflineStore.clearAutomatic(MainActivity.this); }
    }

    private static final int MUSIC_FOLDER_REQUEST = 91;

    @Override protected void onActivityResult(int requestCode, int resultCode, android.content.Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != MUSIC_FOLDER_REQUEST || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        android.net.Uri uri = data.getData();
        try {
            getContentResolver().takePersistableUriPermission(uri, android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) { android.util.Log.w("SpotLocal", "Persistable permission unavailable for music folder"); }
        LocalMusicStore.addFolder(this, uri.toString());
        queuePool.execute(() -> {
            LocalMusicStore.scan(this);
            notifyLocalMusicChanged();
        });
    }

    private void notifyLocalMusicChanged() {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            web.evaluateJavascript("window.dispatchEvent(new Event('spotitube-local-music'))", null);
        });
    }

    private void copyFile(File source, File target) throws java.io.IOException {
        try (InputStream input = new java.io.FileInputStream(source);
             OutputStream output = new java.io.FileOutputStream(target)) {
            byte[] buffer = new byte[8192];
            for (int count; (count = input.read(buffer)) != -1;) output.write(buffer, 0, count);
        }
    }

    private void dispatchDownload(String id, String status, float progress, long received, long total) {
        String payload = "{\"id\":\"" + id + "\",\"status\":\"" + status
            + "\",\"progress\":" + progress + ",\"received\":" + received + ",\"total\":" + total + "}";
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            web.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('spotitube-download',{detail:" + payload + "}))", null);
        });
    }

    public boolean canShowUpdate() { return resumed && !isFinishing() && !isDestroyed() && !resolving && (controller == null || !controller.getPlayWhenReady()); }
    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        handler.removeCallbacks(poll);
        poll.run();
        // Undo any WebView-level JS pausing; the page re-dispatches its
        // room resync on 'spotitube-resume' below.
        web.onResume();
        web.evaluateJavascript("window.dispatchEvent(new Event('spotitube-resume'))", null);
        updates.onStart();
    }
    // Deliberately no web.onPause(): it suspends JS timers while minimized,
    // which starves the Listen Together realtime heartbeat and drops the
    // room. Playback lives in PlaybackService, not the WebView.
    @Override protected void onPause() { resumed = false; super.onPause(); }
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.dispatchEvent(new Event('spotitube-back', {cancelable:true}))",
            unhandled -> { if ("true".equals(unhandled) && !isFinishing()) super.onBackPressed(); });
    }

    @Override public void onDestroy() {
        updates.close();
        handler.removeCallbacks(poll);
        queuePool.shutdownNow();
        worker.shutdownNow();
        MediaController.releaseFuture(connection);
        web.destroy();
        super.onDestroy();
    }
}
