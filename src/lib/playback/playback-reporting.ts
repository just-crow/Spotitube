import { useEffect, useState } from 'react';
import { androidPlaybackReporting } from '../platform';
import { read, write } from '../storage';
import { supabase } from '../supabase';

const preference = 'spotitube-android-error-reports';
let uploading = false;

export function stopPlaybackReporting() {
  androidPlaybackReporting()?.configure(false);
}

export function usePlaybackReporting(userId: string | undefined) {
  const [enabled, setEnabled] = useState(() => read(preference, true));
  useEffect(() => {
    const bridge = androidPlaybackReporting();
    if (!bridge) return;
    if (!enabled) {
      bridge.configure(false);
      return;
    }
    // An offline auth refresh can temporarily leave the WebView without a session.
    // Keep collecting on previously enabled devices until sign-out or opt-out.
    if (!userId) return;
    bridge.configure(true);

    let stopped = false;
    async function flush() {
      if (!bridge || stopped || uploading || !navigator.onLine) return;
      uploading = true;
      try {
        const reports: { id: string }[] = JSON.parse(bridge.pending());
        for (const report of reports) {
          if (stopped) return;
          const { error } = await supabase.from('spotitube_errors').insert(report);
          // A retry after a dropped response can encounter the original report.
          if (error && error.code !== '23505' && error.code !== '23514') return;
          bridge.acknowledge(report.id);
        }
      } catch {
        // Keep pending reports for the next online flush.
      } finally {
        uploading = false;
      }
    }

    void flush();
    const timer = window.setInterval(flush, 15_000);
    window.addEventListener('online', flush);
    window.addEventListener('focus', flush);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('online', flush);
      window.removeEventListener('focus', flush);
    };
  }, [enabled, userId]);

  return { enabled, setEnabled(value: boolean) { write(preference, value); setEnabled(value); } };
}
