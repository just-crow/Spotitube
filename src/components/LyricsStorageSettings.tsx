import { useEffect, useState } from 'react';
import { androidLyrics } from '../lib/android-lyrics';

export function LyricsStorageSettings() {
  const [storage, setStorage] = useState({ modelBytes: 0, timingBytes: 0, active: false });
  const [job, setJob] = useState<{ request?: string; stage?: string; progress?: number }>({});
  const [confirm, setConfirm] = useState<'download' | 'model' | 'timings'>();
  const [message, setMessage] = useState('');
  const refresh = async () => {
    const result = await androidLyrics?.lyricsTimingStorage?.();
    if (result) setStorage(JSON.parse(result));
    setJob(JSON.parse((await androidLyrics?.lyricsTimingStatus?.()) || '{}'));
  };
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, []);
  if (!androidLyrics?.lyricsTimingStorage) return null;

  async function remove(model: boolean) {
    setConfirm(undefined);
    const removed = await androidLyrics?.removeLyricsTimingStorage?.(model);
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
      {storage.modelBytes > 0 ?
        <button className="secondary" disabled={storage.active} onClick={() => setConfirm('model')}>Remove model</button> :
        storage.active && job.request === 'model' ?
          <button className="secondary" onClick={() => androidLyrics?.cancelLyricsTiming?.()}>Cancel download</button> :
          <button className="secondary" disabled={storage.active} onClick={() => setConfirm('download')}>Download model</button>}
    </div>
    {job.request === 'model' && job.stage && (storage.active || !storage.modelBytes && job.stage !== 'Model installed') &&
      <p role="status">{job.stage}{job.progress ? ' · ' + Math.round(job.progress * 100) + '%' : ''}</p>}
    <div className="setting-row"><span>Generated timings<small>{Math.ceil(storage.timingBytes / 1024)} KB on this device</small></span>
      <button className="secondary" disabled={!storage.timingBytes || storage.active} onClick={() => setConfirm('timings')}>Delete timings</button></div>
    {confirm && <div className="setting-row">
      <span>{confirm === 'download' ? 'Download the 1.26 GB model? You need 1.30 GB of free space.' :
        confirm === 'model' ? 'Remove the model? Saved word timings will still work.' : 'Delete all generated word timings?'}</span>
      <button className="secondary" onClick={() => setConfirm(undefined)}>Cancel</button>
      <button className="primary" disabled={storage.active} onClick={async () => {
        if (confirm !== 'download') { remove(confirm === 'model'); return; }
        setConfirm(undefined);
        setMessage(await androidLyrics?.downloadLyricsModel?.() ? '' : 'Could not start the download. Try again.');
        refresh();
      }}>{confirm === 'download' ? 'Start download' : 'Delete'}</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </>;
}
