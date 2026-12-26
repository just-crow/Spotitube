package com.spotitube;

import androidx.media3.common.C;
import androidx.media3.common.Timeline;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.LoadControl;
import androidx.media3.exoplayer.analytics.PlayerId;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.TrackGroupArray;
import androidx.media3.exoplayer.trackselection.ExoTrackSelection;
import androidx.media3.exoplayer.upstream.Allocator;

/**
 * Runtime-adaptive LoadControl for Media3 (plan §2). Media3's
 * DefaultLoadControl fixes startup/recovery thresholds at construction time,
 * which meant adaptive profiles only affected preloading. This wrapper keeps
 * one shared DefaultLoadControl (and therefore one allocator) for buffer
 * size/manipulation, and applies the current profile's startup, recovery and
 * forward targets on every decision so playback recovers with the profile
 * selected by AdaptiveBufferPolicy (including hysteresis).
 */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class AdaptiveLoadControl implements LoadControl {
    private final AdaptiveBufferPolicy policy;
    private final DefaultLoadControl base;

    AdaptiveLoadControl(AdaptiveBufferPolicy policy) {
        this.policy = policy;
        // The base only needs to provide allocator/back-buffer behaviour; its
        // fixed timing thresholds are replaced by the adaptive checks below.
        this.base = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(60_000, 120_000, 750, 3_000)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build();
    }

    @Override public void onPrepared(PlayerId playerId) { base.onPrepared(playerId); }

    @Override public void onTracksSelected(Parameters parameters, TrackGroupArray trackGroups, ExoTrackSelection[] selections) {
        base.onTracksSelected(parameters, trackGroups, selections);
    }

    @Override public void onStopped(PlayerId playerId) { base.onStopped(playerId); }

    @Override public void onReleased(PlayerId playerId) { base.onReleased(playerId); }

    @Override public Allocator getAllocator() { return base.getAllocator(); }

    @Override public long getBackBufferDurationUs(PlayerId playerId) { return base.getBackBufferDurationUs(playerId); }

    @Override public boolean retainBackBufferFromKeyframe(PlayerId playerId) {
        return base.retainBackBufferFromKeyframe(playerId);
    }

    @Override public boolean shouldContinuePreloading(Timeline timeline, MediaSource.MediaPeriodId mediaPeriodId, long bufferedDurationUs) {
        return base.shouldContinuePreloading(timeline, mediaPeriodId, bufferedDurationUs);
    }

    @Override public boolean shouldContinueLoading(Parameters parameters) {
        long bufferedMs = parameters.bufferedDurationUs / 1000;
        if (bufferedMs >= policy.profile().forwardMs) return false;
        return base.shouldContinueLoading(parameters);
    }

    @Override public boolean shouldStartPlayback(Parameters parameters) {
        AdaptiveBufferPolicy.Profile profile = policy.profile();
        long remainingMs = remainingMs(parameters);
        long requiredMs = AdaptiveBufferPolicy.requiredMs(profile, parameters.rebuffering, remainingMs, parameters.playbackSpeed);
        long bufferedMs = parameters.bufferedDurationUs / 1000;
        // Never wait for the full startup target when the remainder of the
        // track is already buffered (short tracks / end of song).
        return AdaptiveBufferPolicy.canStart(bufferedMs, remainingMs, requiredMs);
    }

    /** Remaining media time in the current period, or a large sentinel when unknown. */
    private static long remainingMs(Parameters parameters) {
        try {
            Timeline timeline = parameters.timeline;
            if (timeline == null || parameters.mediaPeriodId == null) return Long.MAX_VALUE / 4;
            int index = timeline.getIndexOfPeriod(parameters.mediaPeriodId.periodUid);
            if (index == C.INDEX_UNSET) return Long.MAX_VALUE / 4;
            Timeline.Period period = new Timeline.Period();
            long durationUs = timeline.getPeriod(index, period).durationUs;
            if (durationUs == C.TIME_UNSET || durationUs <= 0) return Long.MAX_VALUE / 4;
            long positionUs = Math.max(0, Math.min(parameters.playbackPositionUs, durationUs));
            return (durationUs - positionUs) / 1000;
        } catch (RuntimeException ignored) {
            return Long.MAX_VALUE / 4;
        }
    }
}
