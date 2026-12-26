import { createRoot } from 'react-dom/client';
import '../style.css';
import './wrapped.css';
import App from './App';

import { supabase } from './lib/supabase';
import { selectOwner } from './lib/storage';
import { flushWrapped } from './lib/wrapped';
import { nativeControl, isNative } from './lib/platform';

const root = createRoot(document.getElementById('root')!);
let active: string | undefined;
supabase.auth.onAuthStateChange((event, session) => {
  const owner = session?.user.id || '';
  if (owner === active) return;
  if (active !== undefined) {
    flushWrapped();
    if (isNative) nativeControl('pause');
  }
  active = owner;
  selectOwner(owner || undefined);
  root.render(<App key={owner} account={owner} recoveryLink={event === 'PASSWORD_RECOVERY'} />);
});
