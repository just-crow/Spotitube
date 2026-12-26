package com.spotitube;

/**
 * Adaptive buffering policy for Media3 (plan §2). Pure Java (no Android
 * dependencies) so the profile table and hysteresis are unit-testable.
 * Downgrades apply immediately; upgrades need two consecutive better
 * samples so profiles do not flap.
 */
final class AdaptiveBufferPolicy {
    enum Quality { EXCELLENT, GOOD, AVERAGE, POOR, UNSTABLE }

    static final class Profile {
        final long startupMs;
        final long recoveryMs;
        final long forwardMs;
        Profile(long startupMs, long recoveryMs, long forwardMs) {
            this.startupMs = startupMs;
            this.recoveryMs = recoveryMs;
            this.forwardMs = forwardMs;
        }
    }

    static Profile profileFor(Quality quality) {
        switch (quality) {
            case EXCELLENT: return new Profile(750, 3_000, 60_000);
            case GOOD: return new Profile(1_500, 5_000, 60_000);
            case AVERAGE: return new Profile(3_000, 10_000, 90_000);
            case POOR: return new Profile(6_000, 15_000, 120_000);
            default: return new Profile(10_000, 25_000, 120_000);
        }
    }

    /** Pre-adaptive behaviour (the old fixed 5 s / 15 s thresholds). */
    static final Profile LEGACY = new Profile(5_000, 15_000, 60_000);

    static Quality classify(long speedBps, long bitrateBps, int interruptions, boolean online) {
        if (!online) return Quality.UNSTABLE;
        Quality quality;
        if (speedBps > 0 && bitrateBps > 0) {
            double ratio = (double) speedBps * 8.0 / bitrateBps;
            quality = ratio >= 8 ? Quality.EXCELLENT
                : ratio >= 3 ? Quality.GOOD
                : ratio >= 1.5 ? Quality.AVERAGE
                : ratio >= 0.8 ? Quality.POOR : Quality.UNSTABLE;
        } else if (speedBps > 0) {
            double mbps = speedBps * 8.0 / 1_000_000.0;
            quality = mbps >= 5 ? Quality.EXCELLENT
                : mbps >= 2 ? Quality.GOOD
                : mbps >= 1 ? Quality.AVERAGE
                : mbps >= 0.35 ? Quality.POOR : Quality.UNSTABLE;
        } else {
            quality = Quality.GOOD; // No measurement yet: optimistic, downgrade fast.
        }
        int demote = interruptions >= 3 ? 2 : interruptions >= 1 ? 1 : 0;
        int at = Math.min(Quality.values().length - 1, quality.ordinal() + demote);
        return Quality.values()[at];
    }

    /**
     * Media-time target required before (re)starting playback: the profile
     * value scaled by playback rate, capped by what remains of the track so
     * a short remainder that is fully buffered can always play.
     */
    static long requiredMs(Profile profile, boolean recovery, long remainingMs, float playbackRate) {
        float rate = Math.max(0.25f, Math.min(4f, playbackRate));
        long target = Math.round((recovery ? profile.recoveryMs : profile.startupMs) * rate);
        if (remainingMs >= 0) target = Math.min(target, remainingMs);
        return target;
    }

    static boolean canStart(long bufferedAheadMs, long remainingMs, long requiredMs) {
        if (bufferedAheadMs >= requiredMs) return true;
        return remainingMs > 0 && bufferedAheadMs >= remainingMs;
    }

    /**
     * Next-track preloading may run once the forward target is buffered —
     * or when the rest of the current song is already buffered (the old
     * fixed 30 s gate wrongly disabled preloading near a song's end).
     */
    static boolean canPreload(long bufferedAheadMs, long remainingMs, long forwardMs) {
        if (bufferedAheadMs >= forwardMs) return true;
        return remainingMs >= 0 && bufferedAheadMs >= remainingMs;
    }

    private Quality quality = Quality.GOOD;
    private int betterStreak = 0;
    private boolean adaptive = true;
    private boolean metered = false;

    synchronized void setAdaptive(boolean adaptive) { this.adaptive = adaptive; }
    synchronized void setMetered(boolean metered) { this.metered = metered; }
    synchronized boolean isMetered() { return metered; }

    synchronized Quality update(long speedBps, long bitrateBps, int interruptions, boolean online, long nowMs) {
        Quality seen = classify(speedBps, bitrateBps, interruptions, online);
        if (seen.ordinal() > quality.ordinal()) {
            quality = seen;
            betterStreak = 0;
        } else if (seen.ordinal() < quality.ordinal()) {
            if (++betterStreak >= 2) {
                quality = seen;
                betterStreak = 0;
            }
        } else {
            betterStreak = 0;
        }
        // Dwell is handled by the caller's sample cadence (~500 ms polls).
        return quality;
    }

    synchronized Quality quality() { return quality; }

    synchronized Profile profile() {
        return adaptive ? profileFor(quality) : LEGACY;
    }

    /**
     * Speculative preload is suspended in battery saver and — when the user
     * asked to reduce mobile data — on metered links. It starts once the
     * current forward buffer target is reached (or the remainder is already
     * buffered).
     */
    synchronized boolean preloadAllowed(long bufferedAheadMs, long remainingMs, boolean batterySaver, boolean reduceMobileData) {
        Profile profile = profile();
        if (!canPreload(bufferedAheadMs, remainingMs, profile.forwardMs)) return false;
        if (batterySaver) return false;
        if (metered && reduceMobileData) return false;
        return true;
    }

    synchronized boolean preloadAllowed(long bufferedAheadMs, long remainingMs, boolean batterySaver) {
        return preloadAllowed(bufferedAheadMs, remainingMs, batterySaver, true);
    }
}
