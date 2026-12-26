import {useEffect,useState,useMemo,useCallback,useRef} from 'react';
import {supabase} from '../lib/supabase';
import {KEYS, read, scoped} from '../lib/storage';
import {loadLedger} from '../lib/wrapped';
import {uuid} from '../lib/format';
import type {Video} from '../types';
import type {FollowedArtist} from '../lib/discovery';
import {empty,migrate,combine,pref,record,values,settings,type Profile,type Signal,type Options} from '../lib/recommendations/profile';

export function useTaste(account:string) {
  const [key]=useState(()=>scoped('spotitube-taste-v1'));
  const [device]=useState(()=>{
    const id=read('spotitube-device-id','') || uuid();
    localStorage.setItem('spotitube-device-id',JSON.stringify(id));
    return id;
  });
  const [local,setLocal]=useState<Profile>(()=>read<Profile|null>('spotitube-taste-v1',null) ??
    migrate(loadLedger(),read('spotitube-listens',[]),read(KEYS.videos,[]),read('spotitube-skips',{}),
      read('spotitube-blocked-videos',{}),read('spotitube-blocked-channels',{}),read('spotitube-followed-artists',[]),
      {autoplay:read('spotitube-autoplay',true),musicOnly:read('spotitube-music-radio',true)}));
  const [remote,setRemote]=useState<Record<string,Profile>>({});
  const [status,setStatus]=useState(account?'Connecting…':'Saved on this device');
  const [storageError,setStorageError]=useState(false);
  const run=useRef(()=>{});
  const latest=useRef(local);
  const profile=useMemo(()=>combine({...remote,[device]:local}),[remote,local,device]);
  useEffect(()=>{
    latest.current=local;
    try {localStorage.setItem(key,JSON.stringify(local));setStorageError(false);}
    catch {setStorageError(true);}
    const timer=setTimeout(()=>run.current(),3500);
    return ()=>clearTimeout(timer);
  },[key,local]);

  useEffect(()=>{
    if(!account) return;
    let disposed=false, busy=false, dirty=false;
    let sent:Profile|undefined;
    async function sync(){
      if(disposed) return;
      if(busy){dirty=true;return;}
      busy=true;
      try{
        const mine=latest.current;
        if(mine!==sent){
          const result=await supabase.from('spotitube_taste').upsert({
            user_id:account,device,updated_at:new Date().toISOString(),profile:{...mine,events:[]}
          });
          if(result.error) throw result.error;
          sent=mine;
        }
        if(disposed) return;
        const {data,error}=await supabase.from('spotitube_taste').select('device,profile').eq('user_id',account).neq('device',device);
        if(error) throw error;
        if(disposed) return;
        const peers:Record<string,Profile>={};
        for(const row of data || []){
          const p=row.profile;
          if(p?.tracks && p.prefs && Object.values(p.tracks as Profile['tracks']).every(t=>t?.video?.id && Array.isArray(t.hours)))
            peers[row.device]=p;
        }
        const reset=Math.max(0,...Object.values(peers).map(p=>p.reset));
        setLocal(p=>p.reset<reset?empty(reset):p);
        setRemote(prev=>JSON.stringify(prev)===JSON.stringify(peers)?prev:peers);
        setStatus('Preferences synced');
      }catch{if(!disposed)setStatus('Sync pending · using this device');}
      finally{ busy=false; if(dirty && !disposed){dirty=false;void sync();} }
    }
    run.current=()=>void sync();
    const visible=()=>{if(!document.hidden) void sync();};
    const timer=setInterval(visible,120000);
    window.addEventListener('online',sync);
    document.addEventListener('visibilitychange',visible);
    void sync();
    return ()=>{ disposed=true; run.current=()=>{};clearInterval(timer);
      window.removeEventListener('online',sync);document.removeEventListener('visibilitychange',visible); };
  },[account,device]);

  const signal=useCallback((v:Video,kind:Signal,id=uuid(),seconds=0)=>setLocal(p=>record(p,v,kind,id,seconds)),[]);
  const change=useCallback((id:string,value:string|FollowedArtist|null)=>setLocal(p=>pref(p,id,value)),[]);
  const option=useCallback(<K extends keyof Options>(name:K,value:Options[K])=>setLocal(p=>pref(p,'opt:'+name,value)),[]);
  const derived=useMemo(()=>({
    options:settings(profile),blocks:values<string>(profile,'block:'),channels:values<string>(profile,'channel:'),
    follows:Object.values(values<FollowedArtist>(profile,'follow:')).sort((a,b)=>b.followedAt-a.followedAt),
    skips:Object.fromEntries(Object.entries(profile.tracks).map(([id,t])=>[id,t.skips]))
  }),[profile]);
  return {...derived,profile,signal,option,change,setLocal,reset:()=>setLocal(empty(Date.now())),
    status:storageError?'Storage full · changes may not persist':status,sync:()=>run.current()};
}
