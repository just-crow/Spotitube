package com.spotitube;

import android.net.Uri;
import android.os.Handler;
import android.util.Log;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

@UnstableApi
public final class PlaybackService extends MediaSessionService {
    private MediaSession session;
    private static PlaybackService active;
    private ExoPlayer player;
    private Handler handler;
    private final PlaybackRecovery recovery = new PlaybackRecovery();
    private Runnable pendingRetry;
    private record PlaybackIncident(int errorCode, int status, String stage, String connection,
            Long age, long occurredAt) {}
    private PlaybackIncident incident;
    private static volatile boolean playbackBuffering;
    private static volatile boolean playbackActive;
    static boolean isPlaybackBuffering() { return playbackBuffering; }
    static boolean isPlaybackActive() { return playbackActive; }
    private static volatile long estimatedBps;
    private static volatile int bufferInterruptions;
    private static volatile String currentQuality = AdaptiveBufferPolicy.Quality.GOOD.name();
    static long estimatedBps() { return estimatedBps; }
    private static volatile String formatLabel = "";
    static String formatLabel() { return formatLabel; }
    static int bufferInterruptions() { return bufferInterruptions; }
    static String currentQuality() { return currentQuality; }
    private final AdaptiveBufferPolicy bufferPolicy = new AdaptiveBufferPolicy();
    private final java.util.ArrayDeque<Long> interruptionTimes = new java.util.ArrayDeque<>();
    private static volatile boolean adaptiveEnabled = true;
    private static volatile boolean adaptivePreparation = true;
    private static volatile boolean reduceMobileData = true;
    private static volatile boolean batterySaverAware = true;
    private static volatile boolean preferLocal = true;
    static void setAdaptiveEnabled(boolean enabled) {
        adaptiveEnabled = enabled;
        if (active != null) active.bufferPolicy.setAdaptive(enabled);
    }
    /** Applies the playback preference toggles from Settings (all defaults on). */
    static void setPlaybackPreferences(boolean adaptiveBuffer, boolean adaptivePrep, boolean reduceMobile, boolean batteryAware, boolean preferLocalFiles) {
        setAdaptiveEnabled(adaptiveBuffer);
        adaptivePreparation = adaptivePrep;
        reduceMobileData = reduceMobile;
        batterySaverAware = batteryAware;
        preferLocal = preferLocalFiles;
    }
    private int recentInterruptions(long now) {
        while (!interruptionTimes.isEmpty() && now - interruptionTimes.peekFirst() > 60_000L) {
            interruptionTimes.pollFirst();
        }
        return interruptionTimes.size();
    }
    private android.media.audiofx.LoudnessEnhancer enhancer;
    private android.media.audiofx.Equalizer equalizer;
    private int boost;
    private int audioSession;
    private static final int[] eqMillibels = new int[3];

    private static final class StreamResolutionException extends java.io.IOException {
        StreamResolutionException(Exception cause) { super("Could not resolve audio", cause); }
    }

    private static <T extends Throwable> T findCause(Throwable failure, Class<T> type) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (type.isInstance(cause)) return type.cast(cause);
        }
        return null;
    }

    private static int httpStatus(Throwable failure) {
        var response = findCause(failure, HttpDataSource.InvalidResponseCodeException.class);
        return response == null ? 0 : response.responseCode;
    }

    private static boolean isNetworkFailure(PlaybackException failure) {
        return failure.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
            || failure.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
            || hasNetworkCause(failure);
    }

    private static boolean hasNetworkCause(Throwable failure) {
        var connection = findCause(failure, HttpDataSource.HttpDataSourceException.class);
        return (connection != null && (connection.reason == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
                || connection.reason == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT))
            || findCause(failure, java.net.SocketException.class) != null
            || findCause(failure, java.net.SocketTimeoutException.class) != null
            || findCause(failure, java.net.UnknownHostException.class) != null;
    }

    private static String streamId(MediaItem item) {
        if (item == null || item.localConfiguration == null) return null;
        Uri uri = item.localConfiguration.uri;
        return "spotitube-stream".equals(uri.getScheme()) ? uri.getHost() : null;
    }

    static boolean isRecovering() { return active != null && active.pendingRetry != null; }

    static String playbackError() {
        if (active == null || isRecovering()) return "";
        PlaybackException failure = active.player.getPlayerError();
        if (failure == null) return "";
        int status = httpStatus(failure);
        String reason;
        if (status == 429) return "Playback failed. The audio server is rate limiting requests. Try again later or tap Next song.";
        if (isNetworkFailure(failure)) reason = "The network connection was interrupted.";
        else if (status != 0) reason = "The audio server returned HTTP " + status + ".";
        else if (findCause(failure, StreamResolutionException.class) != null) reason = "Could not find an audio stream.";
        else if (failure.errorCode == PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND
                || failure.errorCode == PlaybackException.ERROR_CODE_IO_NO_PERMISSION) reason = "The audio file could not be opened.";
        else reason = "The audio could not be played.";
        return "Playback failed. " + reason + " Tap Retry or Next song.";
    }

    static void retryCurrent(String expectedKey) {
        PlaybackService service = active;
        if (service == null) return;
        MediaItem item = service.player.getCurrentMediaItem();
        if (item == null || !item.mediaId.equals(expectedKey)) return;
        service.cancelRetry();
        service.finishIncident("cancelled");
        service.recovery.reset();
        service.prepareAgain(streamId(item));
        service.player.play();
    }

    private void prepareAgain(String refreshId) {
        if (refreshId != null) NewPipeAudioResolver.invalidate(refreshId);
        // The queue keeps its resolver URI, so prepare reopens the source at the current position.
        player.prepare();
    }

    private void cancelRetry() {
        if (pendingRetry == null) return;
        handler.removeCallbacks(pendingRetry);
        pendingRetry = null;
    }

    private void scheduleRecovery(PlaybackException failure) {
        cancelRetry();
        int status = httpStatus(failure);
        Log.w("SpotPlayer", "Playback error " + failure.getErrorCodeName()
            + (status == 0 ? "" : " (HTTP " + status + ")"));
        MediaItem item = player.getCurrentMediaItem();
        String id = streamId(item);
        var response = findCause(failure, HttpDataSource.InvalidResponseCodeException.class);
        String url = response == null ? null : response.dataSpec.uri.toString();
        Long age = id == null || url == null ? null : NewPipeAudioResolver.streamAge(id, url);
        if (incident == null || (status != 0 && incident.status() == 0)) {
            String stage = findCause(failure, StreamResolutionException.class) != null ? "resolve"
                : status != 0 ? "http" : "playback";
            boolean[] network = networkState();
            String connection = !network[0] ? "offline" : network[1] ? "cellular" : "other";
            incident = new PlaybackIncident(failure.errorCode, status, stage, connection, age,
                System.currentTimeMillis());
        }
        var retry = player.getPlayWhenReady()
            ? recovery.next(status, id != null, age, isNetworkFailure(failure)) : null;
        if (retry == null) {
            finishIncident("failed");
            return;
        }
        pendingRetry = () -> {
            pendingRetry = null;
            if (active == this && player.getPlayerError() == failure && player.getPlayWhenReady()
                    && java.util.Objects.equals(item, player.getCurrentMediaItem())) {
                if (retry.refresh() && url != null) NewPipeAudioResolver.invalidateRejected(id, url);
                prepareAgain(null);
            } else finishIncident("cancelled");
        };
        handler.postDelayed(pendingRetry, retry.delayMs());
    }

    private void finishIncident(String outcome) {
        if (incident == null) return;
        PlaybackReports.add(this, incident.errorCode(), incident.status(), incident.stage(),
            incident.connection(), incident.age(), recovery.retries(), outcome, incident.occurredAt());
        incident = null;
    }

    /** Routes PCM through the AutoLeveler (about -17 dBFS, fast-down/slow-up). */
    private static final class NormalizingRenderersFactory extends androidx.media3.exoplayer.DefaultRenderersFactory {
        NormalizingRenderersFactory(android.content.Context context) {
            super(context);
        }

        @Override protected androidx.media3.exoplayer.audio.AudioSink buildAudioSink(
            android.content.Context context, boolean enableFloatOutput, boolean enableAudioOffload) {
            return new androidx.media3.exoplayer.audio.DefaultAudioSink.Builder(context)
                .setAudioProcessors(new androidx.media3.common.audio.AudioProcessor[] { new AutoLeveler() })
                .setEnableFloatOutput(enableFloatOutput)
                .build();
        }
    }

    private boolean[] networkState() {
        // {online, metered}
        try {
            android.net.ConnectivityManager manager = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            android.net.Network network = manager.getActiveNetwork();
            if (network == null) return new boolean[] {false, false};
            android.net.NetworkCapabilities caps = manager.getNetworkCapabilities(network);
            boolean metered = caps != null && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR);
            return new boolean[] {true, metered};
        } catch (Exception ignored) { return new boolean[] {true, false}; }
    }


    @Override public void onCreate() {
        super.onCreate();
        bufferPolicy.setAdaptive(adaptiveEnabled);
        boolean[] initialNetwork = networkState();
        bufferPolicy.setMetered(initialNetwork[1]);
        bufferInterruptions = 0;
        interruptionTimes.clear();
        // Adaptive start/recovery/forward targets are applied at runtime by
        // AdaptiveLoadControl; the policy reads the current profile on every
        // decision and adapts continuously with hysteresis.
        AdaptiveLoadControl loadControl = new AdaptiveLoadControl(bufferPolicy);
        androidx.media3.exoplayer.upstream.DefaultBandwidthMeter bandwidthMeter =
            new androidx.media3.exoplayer.upstream.DefaultBandwidthMeter.Builder(this).build();
        player = new ExoPlayer.Builder(this, new NormalizingRenderersFactory(this))
            .setBandwidthMeter(bandwidthMeter)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(
                new androidx.media3.datasource.ResolvingDataSource.Factory(
                    new androidx.media3.datasource.DefaultDataSource.Factory(this), spec -> {
                        if (!"spotitube-stream".equals(spec.uri.getScheme())) return spec;
                        String id = spec.uri.getHost();
                        if (id == null || !id.matches("[A-Za-z0-9_-]{11}")) {
                            throw new java.io.IOException("Invalid video ID");
                        }
                        // Unified source order: with "prefer local recordings" on,
                        // matched local files win, then offline downloads, then
                        // online; with it off, offline downloads win and a local
                        // file is the fallback when streaming is unavailable.
                        String localUri = preferLocal ? LocalMusicStore.uriForVideo(this, id) : null;
                        if (localUri != null) return spec.withUri(android.net.Uri.parse(localUri));
                        java.io.File file = OfflineStore.fileFor(this, id);
                        if (file != null) return spec.withUri(android.net.Uri.fromFile(file));
                        if (!preferLocal) {
                            String fallbackLocal = LocalMusicStore.uriForVideo(this, id);
                            if (fallbackLocal != null) return spec.withUri(android.net.Uri.parse(fallbackLocal));
                        }
                        try {
                            return spec.withUri(android.net.Uri.parse(NewPipeAudioResolver.resolve(id)));
                        } catch (Exception failure) {
                            throw new StreamResolutionException(failure);
                        }
                    })).setLoadErrorHandlingPolicy(new DefaultLoadErrorHandlingPolicy() {
                        @Override public long getRetryDelayMsFor(LoadErrorInfo info) {
                            int status = httpStatus(info.exception);
                            // Leave network recovery to the service so both layers cannot retry the same failure.
                            if (status != 0 || hasNetworkCause(info.exception)) return C.TIME_UNSET;
                            return super.getRetryDelayMsFor(info);
                        }
                    }))
            .build();
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        player.setHandleAudioBecomingNoisy(true);
        player.setWakeMode(C.WAKE_MODE_NETWORK);
        active = this;
        handler = new Handler(player.getApplicationLooper());
        ExoPlayer.PreloadConfiguration nextTrack = new ExoPlayer.PreloadConfiguration(15_000_000);
        Runnable updatePreloading = new Runnable() {
            @Override public void run() {
                if (active != PlaybackService.this) return;
                boolean[] network = networkState();
                bufferPolicy.setMetered(network[1]);
                int playbackState = player.getPlaybackState();
                playbackActive = player.getPlayWhenReady()
                    && (playbackState == androidx.media3.common.Player.STATE_READY
                        || playbackState == androidx.media3.common.Player.STATE_BUFFERING);
                long now = System.currentTimeMillis();
                bufferInterruptions = recentInterruptions(now);
                // DefaultBandwidthMeter reports bits/second; the policy and
                // diagnostics use bytes/second.
                estimatedBps = bandwidthMeter.getBitrateEstimate() / 8;
                androidx.media3.common.Format audioFormat = player.getAudioFormat();
                long bitrate = audioFormat == null ? 0 : audioFormat.bitrate;
                if (audioFormat != null) {
                    StringBuilder label = new StringBuilder();
                    if (audioFormat.sampleRate > 0) label.append(audioFormat.sampleRate / 1000).append(" kHz");
                    if (audioFormat.bitrate > 0) {
                        if (label.length() > 0) label.append(" · ");
                        label.append(Math.round(audioFormat.bitrate / 1000.0)).append(" kbps");
                    }
                    formatLabel = label.toString();
                }
                AdaptiveBufferPolicy.Quality quality = bufferPolicy.update(
                    estimatedBps, bitrate, bufferInterruptions, network[0], now);
                currentQuality = quality.name();
                boolean batterySaver = false;
                try {
                    android.os.PowerManager power = (android.os.PowerManager) getSystemService(POWER_SERVICE);
                    batterySaver = power != null && power.isPowerSaveMode();
                } catch (Exception ignored) {}
                long bufferedAhead = player.getBufferedPosition() - player.getCurrentPosition();
                long duration = player.getDuration();
                long remaining = duration == C.TIME_UNSET ? Long.MAX_VALUE / 4
                    : Math.max(0, duration - player.getCurrentPosition());
                boolean canPreload = player.isPlaying() && adaptivePreparation
                    && bufferPolicy.preloadAllowed(bufferedAhead, remaining,
                        batterySaver && batterySaverAware, reduceMobileData);
                ExoPlayer.PreloadConfiguration configuration = canPreload
                    ? nextTrack : ExoPlayer.PreloadConfiguration.DEFAULT;
                if (player.getPreloadConfiguration() != configuration) player.setPreloadConfiguration(configuration);
                handler.postDelayed(this, 500);
            }
        };
        handler.post(updatePreloading);
        player.addListener(new androidx.media3.common.Player.Listener() {
            @Override public void onMediaItemTransition(MediaItem item, int reason) {
                cancelRetry();
                finishIncident("cancelled");
                recovery.reset();
            }

            @Override public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                if (!playWhenReady && pendingRetry != null) {
                    cancelRetry();
                    finishIncident("cancelled");
                }
            }

            @Override public void onPlayerError(PlaybackException failure) { scheduleRecovery(failure); }

            private int lastPlaybackState = androidx.media3.common.Player.STATE_IDLE;
            @Override public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) {
                    finishIncident("recovered");
                    recovery.reset();
                }
                if (state == androidx.media3.common.Player.STATE_BUFFERING
                        && lastPlaybackState == androidx.media3.common.Player.STATE_READY
                        && player.getPlayWhenReady()) {
                    interruptionTimes.addLast(System.currentTimeMillis());
                    bufferInterruptions = recentInterruptions(System.currentTimeMillis());
                }
                lastPlaybackState = state;
                playbackBuffering = state == androidx.media3.common.Player.STATE_BUFFERING;
                if (state != androidx.media3.common.Player.STATE_READY) {
                    player.setPreloadConfiguration(ExoPlayer.PreloadConfiguration.DEFAULT);
                }
            }
            @Override public void onAudioSessionIdChanged(int id) {
                audioSession = id;
                releaseEnhancer();
                releaseEqualizer();
                applyBoost();
                applyEqualizer();
            }
        });
        session = new MediaSession.Builder(this, player).build();
    }

    @Override public MediaSession onGetSession(MediaSession.ControllerInfo controller) {
        return session;
    }

    static void setBoost(int millibels) {
        if (active == null) return;
        active.boost = millibels;
        active.applyBoost();
    }

    static void setNormalize(boolean enabled) {
        AutoLeveler.enabled = enabled;
    }

    /** Bass/mid/treble gains in millibels, mapped across the device EQ bands. */
    static void setEqualizer(int bassMb, int midMb, int trebleMb) {
        eqMillibels[0] = bassMb;
        eqMillibels[1] = midMb;
        eqMillibels[2] = trebleMb;
        if (active != null) active.applyEqualizer();
    }

    private void applyEqualizer() {
        if (audioSession <= 0) return;
        boolean flat = eqMillibels[0] == 0 && eqMillibels[1] == 0 && eqMillibels[2] == 0;
        if (flat) { releaseEqualizer(); return; }
        try {
            if (equalizer == null) equalizer = new android.media.audiofx.Equalizer(0, audioSession);
            int bands = equalizer.getNumberOfBands();
            int lo = equalizer.getBandLevelRange()[0];
            int hi = equalizer.getBandLevelRange()[1];
            for (int band = 0; band < bands; band++) {
                double t = bands <= 1 ? 0.5 : (double) band / (bands - 1);
                double level = t < 0.5
                    ? eqMillibels[0] + (eqMillibels[1] - eqMillibels[0]) * t * 2
                    : eqMillibels[1] + (eqMillibels[2] - eqMillibels[1]) * (t - 0.5) * 2;
                int mb = (int) Math.max(lo, Math.min(hi, Math.round(level)));
                equalizer.setBandLevel((short) band, (short) mb);
            }
            equalizer.setEnabled(true);
        } catch (RuntimeException unavailable) {
            releaseEqualizer();
        }
    }

    private void releaseEqualizer() {
        if (equalizer != null) { equalizer.release(); equalizer = null; }
    }

    private void applyBoost() {
        if (boost == 0) { releaseEnhancer(); return; }
        if (audioSession <= 0) return;
        try {
            if (enhancer == null) enhancer = new android.media.audiofx.LoudnessEnhancer(audioSession);
            enhancer.setTargetGain(boost);
            enhancer.setEnabled(true);
        } catch (RuntimeException unavailable) { releaseEnhancer(); }
    }

    private void releaseEnhancer() {
        if (enhancer != null) { enhancer.release(); enhancer = null; }
    }

    @Override public void onTaskRemoved(android.content.Intent rootIntent) {
        if (session != null) {
            session.getPlayer().pause();
            session.getPlayer().clearMediaItems();
        }
        stopSelf();
    }

    @Override public void onDestroy() {
        finishIncident("cancelled");
        handler.removeCallbacksAndMessages(null);
        playbackBuffering = false;
        playbackActive = false;
        active = null;
        releaseEnhancer();
        releaseEqualizer();
        session.getPlayer().release();
        session.release();
        super.onDestroy();
    }
}



