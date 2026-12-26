package com.spotitube;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

@UnstableApi
public final class PlaybackService extends MediaSessionService {
    private MediaSession session;
    private static PlaybackService active;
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
        ExoPlayer player = new ExoPlayer.Builder(this, new NormalizingRenderersFactory(this))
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
                            throw new java.io.IOException("Could not resolve audio", failure);
                        }
                    })))
            .build();
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        player.setHandleAudioBecomingNoisy(true);
        player.setWakeMode(C.WAKE_MODE_NETWORK);
        active = this;
        android.os.Handler handler = new android.os.Handler(player.getApplicationLooper());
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
            private int attempts;

            @Override public void onMediaItemTransition(androidx.media3.common.MediaItem item, int reason) {
                attempts = 0;
            }

            @Override public void onPlayerError(androidx.media3.common.PlaybackException failure) {
                // A rejected stream address (403/429) will reject again: MainActivity
                // re-resolves a fresh one instead. Only transient IO errors retry here.
                if (failure.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) return;
                if (attempts >= 3 || failure.errorCode < 2000 || failure.errorCode >= 3000) return;
                long delay = new long[] { 1000, 3000, 8000 }[attempts++];
                handler.postDelayed(() -> {
                    if (active == PlaybackService.this && player.getPlayerError() == failure
                        && player.getPlayWhenReady()) player.prepare();
                }, delay);
            }

            private int lastPlaybackState = androidx.media3.common.Player.STATE_IDLE;
            @Override public void onPlaybackStateChanged(int state) {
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



