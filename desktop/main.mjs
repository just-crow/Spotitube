import { createLyricsJobs } from './lyrics.mjs';
import { app, BrowserWindow, ipcMain, protocol, net, dialog, shell, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Catalog, validId } from './catalog.mjs';
import { Downloads } from './downloads.mjs';
import { createMediaServer } from './media-server.mjs';
import electronUpdater from 'electron-updater';
import { DesktopUpdater } from './updater.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
protocol.registerSchemesAsPrivileged([{ scheme: 'spotitube', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);
if (process.env.SPOTITUBE_DESKTOP_TEST_PROFILE) app.setPath('userData', path.resolve(process.env.SPOTITUBE_DESKTOP_TEST_PROFILE));
const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();
let window, catalog, downloads, mediaServer, updates;
let playbackResolution, preloadResolution;
const tools = app.isPackaged ? path.join(process.resourcesPath, 'tools') : path.join(here, 'tools');
const web = path.join(here, 'web');
const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self' https: wss:; media-src 'self' http://127.0.0.1:* blob:; font-src 'self' https: data:; frame-src https://www.youtube.com https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'";

if (locked) app.whenReady().then(async () => {
  updates = new DesktopUpdater(electronUpdater.autoUpdater, { packaged: app.isPackaged && !process.env.SPOTITUBE_DESKTOP_TEST_PROFILE, version: app.getVersion(), changed: state => { if (window && !window.isDestroyed()) window.webContents.send('desktop-update', state); } });
  catalog = new Catalog(tools, { fetcher: (url, init) => net.fetch(url, init), cachePath: path.join(app.getPath('userData'), 'stream-cache.json') });
  downloads = new Downloads(path.join(app.getPath('userData'), 'downloads'), catalog, jobs => { if (window && !window.isDestroyed()) window.webContents.send('downloads', jobs); }, (url, init) => net.fetch(url, init));
  mediaServer = await createMediaServer(catalog, downloads, (url, init) => net.fetch(url, init));
  protocol.handle('spotitube', async request => {
    const url = new URL(request.url);
    if (url.hostname !== 'app') return new Response('Not found', { status: 404 });
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.resolve(web, '.' + relative);
    if (!file.startsWith(web + path.sep) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(response.headers); headers.set('Content-Security-Policy', csp);
    headers.set('Content-Type', contentTypes[path.extname(file)] || 'application/octet-stream');
    return new Response(response.body, { headers });
  });
  const lyrics = createLyricsJobs(path.join(app.getPath('userData'), 'lyrics'), id => downloads.local(id), async (id, signal) => {
    const stream = await catalog.resolve(id, false, signal);
    return net.fetch(stream.url, { headers: stream.headers, signal });
  });
  ipcMain.handle('spotitube', async (event, method, args) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame || !event.senderFrame.url.startsWith('spotitube://app/')) throw new Error('Untrusted caller.');
    if (/^(lyrics|startLyrics|cancelLyrics|downloadLyrics|deleteLyrics)/.test(method)) return lyrics(method, args);
    switch (method) {
      case 'bootstrap': return { version: app.getVersion() + ' Â· Windows', jobs: downloads.snapshot(), update: updates.snapshot() };
      case 'resolve': {
        if (!validId(args.id)) throw new Error('Invalid video.');
        let signal;
        if (args.purpose === 'playback') {
          playbackResolution?.abort(); preloadResolution?.abort();
          playbackResolution = new AbortController(); signal = playbackResolution.signal;
        } else if (args.purpose === 'preload') {
          preloadResolution?.abort(); preloadResolution = new AbortController(); signal = preloadResolution.signal;
        }
        const stream = downloads.local(args.id) ? { format: 'Offline audio', until: 'local', prepareMs: 0 } : await catalog.resolve(args.id, Boolean(args.refresh), signal);
        return { url: `${mediaServer.url(args.id)}?v=${stream.until}`, format: stream.format, prepareMs: stream.prepareMs };
      }
      case 'cancelPreload': preloadResolution?.abort(); return true;
      case 'metadata': return catalog.metadata(args.id);
      case 'search': return catalog.search(args.query, args.musicOnly !== false);
      case 'related': return catalog.related(args.id);
      case 'radio': { const seed = await catalog.metadata(args.id); return (await catalog.search(seed.author_name + ' songs', args.musicOnly !== false)).filter(v => v.id !== args.id); }
      case 'playlist': return catalog.playlist(args.id);
      case 'spotifyPlaylist': {
        if (typeof args.id !== 'string' || !/^[A-Za-z0-9]{22}$/.test(args.id)) throw new Error('Invalid Spotify playlist.');
        const response = await net.fetch('https://open.spotify.com/embed/playlist/' + args.id, { signal: AbortSignal.timeout(15000), redirect: 'error' });
        if (!response.ok) throw new Error('Could not open the Spotify playlist. Check that it is public.');
        return response.text();
      }
      case 'artist': return catalog.artist(args.url);
      case 'download': downloads.enqueue(args); return true;
      case 'deleteDownload': downloads.remove(args.id); return true;
      case 'cancelDownload': downloads.cancel(args.id); return true;
      case 'retryDownload': downloads.retry(args.id); return true;
      case 'checkUpdates': return updates.check();
      case 'updateState': return updates.snapshot();
      case 'installUpdate': return updates.install();
      default: throw new Error('Unsupported operation.');
    }
  });
  window = new BrowserWindow({ width: 1400, height: 900, minWidth: 860, minHeight: 620, backgroundColor: '#080a09', title: 'Spotitube', icon: path.join(here, 'icon.png'), show: false,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false, spellcheck: false } });
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('spotitube://app/')) { event.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
  window.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  window.webContents.on('before-input-event', (event, input) => { if (input.control && ['+', '-', '=', '0'].includes(input.key)) event.preventDefault(); });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Spotitube', submenu: [{ label: 'Check for updates', click: async () => {
      await updates.check();
      const state = updates.snapshot();
      if (state.status === 'ready') { const result = await dialog.showMessageBox(window, { message: `Spotitube ${state.availableVersion} is ready`, detail: 'Restart now to install, or close the app later to apply the update.', buttons: ['Restart and install', 'Later'], cancelId: 1 }); if (!result.response) updates.install(); }
      else await dialog.showMessageBox(window, { message: state.status === 'downloading' ? 'Downloading update in the background' : state.status === 'up-to-date' ? 'Spotitube is up to date' : state.error || 'Checking for updates', detail: 'See Settings â†’ App updates for progress.' });
    } }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
  ]));
  window.once('ready-to-show', () => window.show());
  await window.loadURL('spotitube://app/');
  await window.webContents.setVisualZoomLevelLimits(1, 1);
  downloads.pump();
  updates.start();
});
app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { updates?.close(); playbackResolution?.abort(); preloadResolution?.abort(); downloads?.close(); catalog?.close(); mediaServer?.close(); });
