package com.spotitube;

import android.content.Context;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import androidx.documentfile.provider.DocumentFile;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Local music catalog for Android (plan §5): folders granted through the
 * system picker (persisted permissions), indexed metadata, and recording
 * matches. Index lives in filesDir/local-music.json; audio files are
 * played in place via their content URIs, never copied.
 */
final class LocalMusicStore {
    private LocalMusicStore() {}

    private static final String[] EXTENSIONS = {".mp3", ".flac", ".m4a", ".aac", ".wav", ".ogg", ".opus"};
    private static final int MAX_FILES = 20000;

    static boolean isSupportedAudio(String name) {
        String lower = name.toLowerCase();
        for (String ext : EXTENSIONS) if (lower.endsWith(ext)) return true;
        return false;
    }

    static String localIdForUri(String uri) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-1").digest(uri.getBytes(StandardCharsets.UTF_8));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(digest).substring(0, 11);
        } catch (java.security.NoSuchAlgorithmException impossible) {
            return Integer.toString(Math.abs(uri.hashCode())).substring(0, 11);
        }
    }

    private static File indexFile(Context context) {
        return new File(context.getFilesDir(), "local-music.json");
    }

    static synchronized JSONObject load(Context context) {
        try {
            File file = indexFile(context);
            if (!file.exists()) return new JSONObject().put("folders", new JSONArray()).put("recordings", new JSONArray()).put("matches", new JSONObject());
            JSONObject parsed = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            if (!parsed.has("folders")) parsed.put("folders", new JSONArray());
            if (!parsed.has("recordings")) parsed.put("recordings", new JSONArray());
            if (!parsed.has("matches")) parsed.put("matches", new JSONObject());
            return parsed;
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static synchronized void save(Context context, JSONObject index) {
        try {
            File temp = new File(context.getFilesDir(), "local-music.tmp");
            Files.write(temp.toPath(), index.toString().getBytes(StandardCharsets.UTF_8));
            Files.move(temp.toPath(), indexFile(context).toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        } catch (Exception ignored) {
            android.util.Log.w("SpotLocal", "Could not persist local music index");
        }
    }

    static synchronized void addFolder(Context context, String uri) {
        JSONObject index = load(context);
        JSONArray folders = index.optJSONArray("folders");
        for (int i = 0; i < folders.length(); i++) if (uri.equals(folders.optString(i))) return;
        folders.put(uri);
        save(context, index);
    }

    static synchronized void removeFolder(Context context, String folderUri) {
        if (folderUri == null || folderUri.isEmpty()) return;
        try {
            JSONObject index = load(context);
            JSONArray folders = index.optJSONArray("folders");
            JSONArray kept = new JSONArray();
            for (int i = 0; i < folders.length(); i++) {
                String value = folders.optString(i);
                if (!folderUri.equals(value)) kept.put(value);
            }
            index.put("folders", kept);
            save(context, index);
            try {
                context.getContentResolver().releasePersistableUriPermission(
                    Uri.parse(folderUri), android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {}
        } catch (Exception ignored) {}
    }

    static synchronized void setMatch(Context context, String localId, String videoId) {
        if (localId == null || localId.isEmpty()) return;
        try {
            JSONObject index = load(context);
            JSONObject matches = index.optJSONObject("matches");
            if (videoId == null || videoId.isEmpty()) matches.remove(localId);
            else matches.put(localId, videoId);
            save(context, index);
        } catch (Exception ignored) {}
    }

    /** Snapshot JSON for the JS bridge: {folders, recordings, matches}. */
    static synchronized String snapshotJson(Context context) {
        JSONObject index = load(context);
        JSONArray recordings = index.optJSONArray("recordings");
        JSONArray alive = new JSONArray();
        for (int i = 0; i < recordings.length(); i++) {
            JSONObject rec = recordings.optJSONObject(i);
            if (rec == null) continue;
            if (uriReadable(context, rec.optString("uri"))) alive.put(rec);
        }
        try { index.put("recordings", alive); } catch (Exception ignored) {}
        return index.toString();
    }

    static boolean uriReadable(Context context, String uriString) {
        if (uriString == null || uriString.isEmpty()) return false;
        try {
            DocumentFile doc = DocumentFile.fromSingleUri(context, Uri.parse(uriString));
            return doc != null && doc.exists() && doc.canRead();
        } catch (Exception ignored) {
            return false;
        }
    }

    /** Content URI for a playback id: a local id itself, or a matched video id. */
    static synchronized String uriForVideo(Context context, String id) {
        if (id == null) return null;
        JSONObject index = load(context);
        JSONArray recordings = index.optJSONArray("recordings");
        for (int i = 0; i < recordings.length(); i++) {
            JSONObject rec = recordings.optJSONObject(i);
            if (rec != null && id.equals(rec.optString("id"))) {
                String uri = rec.optString("uri");
                if (uriReadable(context, uri)) return uri;
            }
        }
        JSONObject matches = index.optJSONObject("matches");
        for (java.util.Iterator<String> keys = matches.keys(); keys.hasNext();) {
            String localId = keys.next();
            if (!id.equals(matches.optString(localId))) continue;
            for (int i = 0; i < recordings.length(); i++) {
                JSONObject rec = recordings.optJSONObject(i);
                if (rec != null && localId.equals(rec.optString("id"))) {
                    String uri = rec.optString("uri");
                    if (uriReadable(context, uri)) return uri;
                }
            }
        }
        return null;
    }

    /** Walk granted folders, probe tags with MediaMetadataRetriever, persist incrementally. */
    static void scan(Context context) {
        JSONObject index = load(context);
        JSONArray folders = index.optJSONArray("folders");
        JSONArray previous = index.optJSONArray("recordings");
        java.util.Map<String, JSONObject> byUri = new java.util.HashMap<>();
        for (int i = 0; i < previous.length(); i++) {
            JSONObject rec = previous.optJSONObject(i);
            if (rec != null) byUri.put(rec.optString("uri"), rec);
        }
        JSONArray scanned = new JSONArray();
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (int f = 0; f < folders.length(); f++) {
            DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(folders.optString(f)));
            if (root == null) continue;
            walk(context, root, byUri, scanned, seen);
            if (scanned.length() >= MAX_FILES) break;
        }
        // Manual matches survive rescans; drop matches for vanished recordings.
        JSONObject matches = index.optJSONObject("matches");
        java.util.Set<String> aliveIds = new java.util.HashSet<>();
        for (int i = 0; i < scanned.length(); i++) aliveIds.add(scanned.optJSONObject(i).optString("id"));
        for (java.util.Iterator<String> keys = matches.keys(); keys.hasNext();) {
            String localId = keys.next();
            if (!aliveIds.contains(localId)) matches.remove(localId);
        }
        try { index.put("recordings", scanned); } catch (Exception ignored) {}
        save(context, index);
    }

    private static void walk(Context context, DocumentFile dir, java.util.Map<String, JSONObject> previous,
                             JSONArray scanned, java.util.Set<String> seen) {
        if (scanned.length() >= MAX_FILES) return;
        DocumentFile[] children = dir.listFiles();
        if (children == null) return;
        for (DocumentFile child : children) {
            if (child.isDirectory()) {
                walk(context, child, previous, scanned, seen);
            } else if (child.isFile() && isSupportedAudio(child.getName() == null ? "" : child.getName())) {
                String uri = child.getUri().toString();
                if (!seen.add(uri)) continue;
                JSONObject old = previous.get(uri);
                long modified = child.lastModified();
                long size = child.length();
                if (old != null && old.optLong("mtimeMs") == modified && old.optLong("sizeBytes") == size) {
                    scanned.put(old);
                    continue;
                }
                if (PlaybackService.isPlaybackActive()) {
                    try { Thread.sleep(60); } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                scanned.put(probe(context, child, uri, size, modified));
            }
            if (scanned.length() >= MAX_FILES) return;
        }
    }

    private static JSONObject probe(Context context, DocumentFile file, String uri, long size, long modified) {
        String title = "", artist = "", album = "";
        long durationSec = 0;
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(context, file.getUri());
            title = value(retriever, MediaMetadataRetriever.METADATA_KEY_TITLE);
            artist = value(retriever, MediaMetadataRetriever.METADATA_KEY_ARTIST);
            if (artist.isEmpty()) artist = value(retriever, MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST);
            album = value(retriever, MediaMetadataRetriever.METADATA_KEY_ALBUM);
            String duration = value(retriever, MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (!duration.isEmpty()) durationSec = Long.parseLong(duration) / 1000;
        } catch (Exception ignored) {
            // Filename fallback below still indexes the file.
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
        String name = file.getName() == null ? uri : file.getName();
        if (title.isEmpty()) {
            String base = name.replaceFirst("\\.[^.]+$", "").replaceFirst("^\\d+\\s*[-._]\\s*", "").trim();
            String[] parts = base.split("\\s+[-\\u2013\\u2014]\\s+");
            if (parts.length >= 2 && !parts[0].trim().isEmpty()) {
                artist = parts[0].trim();
                title = base.substring(parts[0].length()).replaceFirst("^\\s*[-\\u2013\\u2014]\\s*", "").trim();
            } else {
                title = base.isEmpty() ? name : base;
            }
        }
        String format = "";
        String lower = name.toLowerCase();
        for (String ext : EXTENSIONS) if (lower.endsWith(ext)) format = ext;
        try {
            return new JSONObject()
                .put("id", localIdForUri(uri))
                .put("uri", uri)
                .put("path", uri)
                .put("title", title)
                .put("artist", artist)
                .put("album", album)
                .put("durationSec", durationSec)
                .put("sizeBytes", size)
                .put("mtimeMs", modified)
                .put("format", format);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static String value(MediaMetadataRetriever retriever, int key) {
        try {
            String value = retriever.extractMetadata(key);
            return value == null ? "" : value.trim();
        } catch (Exception ignored) { return ""; }
    }
}
