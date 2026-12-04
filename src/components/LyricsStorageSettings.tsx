import { useEffect, useState } from 'react';
import { androidLyrics } from '../lib/android-lyrics';

export function LyricsStorageSettings() {
  const [storage, setStorage] = useState({ modelBytes: 0, timingBytes: 0, active: false });
  const [message, setMessage] = useState('');
  const refresh = () => {
    const result = androidLyrics?.lyricsTimingStorage?.();
    if (result) setStorage(JSON.parse(result));
  };
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, []);
  if (!androidLyrics?.lyricsTimingStorage) return null;

  function remove(model: boolean) {
    if (!window.confirm(model ? 'Remove the local lyrics model?' : 'Delete all generated word timings?')) return;
    const removed = androidLyrics?.removeLyricsTimingStorage?.(model);
    if (removed && !model) {
      try {
        Object.keys(localStorage).filter(key => key.startsWith('spotitube-local-lyrics:'))
          .forEach(key => localStorage.removeItem(key));
      } catch { /* Native timing files have already been removed. */ }
    }
    setMessage(removed ? 'Removed' : 'Could not remove. Try again after analysis finishes.');
    refresh();
  }

  return <>
    <h3>On-device lyrics</h3>
    <div className="setting-row"><span>Alignment model<small>{storage.modelBytes ?
      (storage.modelBytes / 1e9).toFixed(2) + ' GB installed' : 'Optional 1.26 GB download'}</small></span>
      <button className="secondary" disabled={!storage.modelBytes || storage.active} onClick={() => remove(true)}>Remove model</button></div>
    <div className="setting-row"><span>Generated timings<small>{Math.ceil(storage.timingBytes / 1024)} KB on this device</small></span>
      <button className="secondary" disabled={!storage.timingBytes || storage.active} onClick={() => remove(false)}>Delete timings</button></div>
    {message && <p role="status">{message}</p>}
  </>;
}
