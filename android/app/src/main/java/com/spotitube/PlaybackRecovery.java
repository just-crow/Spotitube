package com.spotitube;

/** Retry budget for the current playback attempt. */
final class PlaybackRecovery {
    record Retry(long delayMs, boolean refresh) {}
    private static final long[] NETWORK_DELAYS_MS = {1000, 3000, 8000};
    private boolean waitedForFreshStream;
    private boolean refreshed;
    private int networkRetries;
    private int retries;

    Retry next(int httpStatus, boolean onlineSource, Long streamAgeMs, boolean networkFailure) {
        if (httpStatus == 403 && onlineSource && streamAgeMs != null && streamAgeMs < 3000
                && !waitedForFreshStream) {
            waitedForFreshStream = true;
            retries++;
            return new Retry(400, false);
        }
        if (onlineSource && (httpStatus == 403 || httpStatus == 404 || httpStatus == 410) && !refreshed) {
            refreshed = true;
            retries++;
            return new Retry(0, true);
        }
        boolean transientFailure = httpStatus == 0 ? networkFailure : isTransientStatus(httpStatus);
        if (transientFailure && networkRetries < NETWORK_DELAYS_MS.length) {
            retries++;
            return new Retry(NETWORK_DELAYS_MS[networkRetries++], false);
        }
        return null;
    }

    int retries() { return retries; }

    private static boolean isTransientStatus(int status) {
        return status == 408 || status == 500 || status == 502 || status == 503 || status == 504;
    }

    void reset() {
        refreshed = false;
        waitedForFreshStream = false;
        networkRetries = 0;
        retries = 0;
    }
}
