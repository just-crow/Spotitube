const { contextBridge, ipcRenderer } = require('electron');
const methods = new Set(['bootstrap', 'resolve', 'cancelPreload', 'playbackActivity', 'metadata', 'search', 'radio', 'related', 'playlist', 'artist', 'download', 'deleteDownload', 'cancelDownload', 'retryDownload', 'checkUpdates', 'updateState', 'installUpdate', 'pickMusicFolders', 'localMusic', 'scanLocalMusic', 'removeMusicFolder', 'setLocalMatch', 'smartCacheStatus', 'enforceSmartCache', 'clearSmartCache', 'cacheLocalRecording', 'setPlaybackPreferences']);
methods.add('spotifyPlaylist');
for (const method of ['lyricsModelInstalled', 'lyricsAudioDownloaded', 'lyricsTimingStatus', 'lyricsTimingRequest',
  'lyricsTimingResult', 'lyricsTimingStorage', 'deleteLyricsTimingStorage', 'cancelLyricsTiming',
  'downloadLyricsModel', 'startLyricsTiming']) methods.add(method);
contextBridge.exposeInMainWorld('SpotitubeDesktop', {
  invoke: (method, args = {}) => {
    if (!methods.has(method)) return Promise.reject(new Error('Unsupported operation.'));
    return ipcRenderer.invoke('spotitube', method, args);
  },
  onDownloads: listener => {
    const handler = (_event, jobs) => listener(jobs);
    ipcRenderer.on('downloads', handler);
    return () => ipcRenderer.removeListener('downloads', handler);
  },
  onUpdate: listener => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('desktop-update', handler);
    return () => ipcRenderer.removeListener('desktop-update', handler);
  },
  onLocalMusic: listener => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('local-music', handler);
    return () => ipcRenderer.removeListener('local-music', handler);
  },
});
