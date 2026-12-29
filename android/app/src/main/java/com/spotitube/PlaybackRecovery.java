package com.spotitube;

/** Retry budget for the current playback attempt. */
final class PlaybackRecovery {
    private static final long[] NETWORK_DELAYS_MS = {1000, 3000, 8000};
    private boolean refreshed;
    private int networkRetries;

    long nextDelayMs(int httpStatus, boolean onlineSource, boolean networkFailure) {
        if (httpStatus == 403 && onlineSource && !refreshed) {
            refreshed = true;
            return 0;
        }
        boolean transientFailure = httpStatus == 0 ? networkFailure : isTransientStatus(httpStatus);
        if (transientFailure && networkRetries < NETWORK_DELAYS_MS.length) {
            return NETWORK_DELAYS_MS[networkRetries++];
        }
        return -1;
    }

    private static boolean isTransientStatus(int status) {
        return status == 408 || status == 500 || status == 502 || status == 503 || status == 504;
    }

    void reset() {
        refreshed = false;
        networkRetries = 0;
    }
}
