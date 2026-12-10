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
    static boolean isPlaybackBuffering() { return playbackBuffering; }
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

    @Override public void onCreate() {
        super.onCreate();
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(60_000, 120_000, 5_000, 15_000)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build();
        ExoPlayer player = new ExoPlayer.Builder(this, new NormalizingRenderersFactory(this))
            .setLoadControl(loadControl)
            .setMediaSourceFactory(new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(
                new androidx.media3.datasource.ResolvingDataSource.Factory(
                    new androidx.media3.datasource.DefaultDataSource.Factory(this), spec -> {
                        if (!"spotitube-stream".equals(spec.uri.getScheme())) return spec;
                        String id = spec.uri.getHost();
                        if (id == null || !id.matches("[A-Za-z0-9_-]{11}")) {
                            throw new java.io.IOException("Invalid video ID");
                        }
                        java.io.File file = OfflineStore.fileFor(this, id);
                        if (file != null) return spec.withUri(android.net.Uri.fromFile(file));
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
                boolean canPreload = player.isPlaying()
                    && player.getBufferedPosition() - player.getCurrentPosition() >= 30_000;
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

            @Override public void onPlaybackStateChanged(int state) {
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
        active = null;
        releaseEnhancer();
        releaseEqualizer();
        session.getPlayer().release();
        session.release();
        super.onDestroy();
    }
}



