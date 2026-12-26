import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { validId } from './catalog.mjs';

/** Loopback-only, unguessable URLs give Chromium standard HTTP range/seek behavior. */
export async function createMediaServer(catalog, downloads, fetcher, localMusic = null) {
  const token = crypto.randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const match = new RegExp(`^/${token}/([\\w-]{11})$`).exec(requestUrl.pathname);
    if (!match || !validId(match[1]) || !['GET', 'HEAD'].includes(req.method) || (req.headers.origin && !['spotitube://app', 'null'].includes(req.headers.origin))) { res.writeHead(403).end(); return; }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const headers = { 'access-control-allow-origin': req.headers.origin === 'null' ? 'null' : 'spotitube://app', 'access-control-expose-headers': 'Content-Length, Content-Range', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=300' };
    try {
      const id = match[1];
      // Resolve the exact source the selection layer chose ("local",
      // "offline", "cache") so preference order is honoured end-to-end.
      const source = requestUrl.searchParams.get('v');
      const download = source === 'local' || source === 'cache' ? null : downloads.local(id);
      const localFile = source === 'local'
        ? (localMusic?.localFileFor?.(id) || localMusic?.fileFor?.(id) || null)
        : source === 'cache'
          ? (localMusic?.cacheFileFor?.(id) || null)
          : source === 'offline'
            ? null
            : (download || localMusic?.fileFor?.(id) || null);
      const file = download || localFile;
      if (file) {
        const size = fs.statSync(file).size; let start = 0, end = size - 1;
        const range = req.headers.range;
        if (range) {
          const parsed = /^bytes=(\d*)-(\d*)$/.exec(range);
          if (!parsed) { res.writeHead(416, headers).end(); return; }
          if (!parsed[1]) start = Math.max(0, size - Number(parsed[2]));
          else { start = Number(parsed[1]); if (parsed[2]) end = Math.min(end, Number(parsed[2])); }
          if (start > end || start >= size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` }).end(); return; }
        }
        const contentType = download ? downloads.mime(id) : (localMusic?.mimeFor?.(file) || downloads.mime(id));
        res.writeHead(range ? 206 : 200, { ...headers, 'Content-Type': contentType, 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
        if (req.method === 'HEAD') res.end(); else await pipeline(fs.createReadStream(file, { start, end }), res, { signal: controller.signal });
      } else {
        const stream = await catalog.resolve(id);
        // A bounded HTTP response lets Chromium fetch/seek in small chunks rather
        // than leaving a whole-track request open and potentially throttled.
        const requested = req.headers.range;
        const parsed = requested && /^bytes=(\d*)-(\d*)$/.exec(requested);
        if (requested && !parsed) { res.writeHead(416, headers).end(); return; }
        let range = requested || 'bytes=0-524287';
        if (parsed?.[1]) {
          const start = Number(parsed[1]);
          range = `bytes=${start}-${Math.min(parsed[2] ? Number(parsed[2]) : Infinity, start + 524287)}`;
        }
        const timeout = setTimeout(() => controller.abort(), 12000);
        timeout.unref?.();
        let response;
        try {
          response = await fetcher(stream.url, { headers: { ...stream.headers, Range: range }, signal: controller.signal });
          if (response.status === 403) {
            // The cached address expired or was revoked: extract a fresh one
            // once and retry, so playback recovers instead of erroring out.
            await response.body?.cancel();
            const fresh = await catalog.resolve(match[1], true);
            timeout.refresh();
            if (fresh.url !== stream.url) {
              response = await fetcher(fresh.url, { headers: { ...fresh.headers, Range: range }, signal: controller.signal });
            }
          }
        }
        catch (error) { clearTimeout(timeout); throw error; }
        for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (response.headers.has(key)) headers[key] = response.headers.get(key);
        try {
          res.writeHead(response.status, headers);
          if (req.method === 'HEAD' || !response.body) { await response.body?.cancel(); res.end(); }
          else {
            const body = Readable.fromWeb(response.body);
            body.on('data', () => timeout.refresh());
            await pipeline(body, res, { signal: controller.signal });
          }
        } finally { clearTimeout(timeout); }
      }
    } catch { if (!res.headersSent) res.writeHead(502, headers); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: id => `http://127.0.0.1:${server.address().port}/${token}/${id}`, close: () => { server.closeAllConnections(); server.close(); } };
}
