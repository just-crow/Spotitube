import {useCallback,useMemo,useEffect,useRef,useState} from 'react';
import type {Video,Playlist} from '../types';
import {affinity,allowed,artist,artistKey,clean,music,rank,recording,type Pick} from '../lib/recommendations/engine';
import {cachedPicks,cache,discover} from '../lib/recommendations/providers';
import {day,monday} from '../lib/recommendations/profile';
import type {useTaste} from './useTaste';

type Taste=ReturnType<typeof useTaste>;
export function useDiscovery(taste:Taste, videos:Video[], likes:string[], lists:Playlist[], uploads:Video[],
  focus:Video[], busy:boolean, refresh:number, home:boolean){
  const {profile:p,options:o,setLocal}=taste;
  const [picks,setPicks]=useState(cachedPicks);
  const [clock,tick]=useState(Date.now);
  const [loading,setLoading]=useState(false);
  useEffect(()=>{
    const wake=()=>tick(Date.now());
    const timer=setInterval(wake,600000);
    window.addEventListener('online',wake);
    document.addEventListener('visibilitychange',wake);
    return ()=>{clearInterval(timer);window.removeEventListener('online',wake);document.removeEventListener('visibilitychange',wake);};
  },[]);
  const model=useMemo(()=>affinity(p,videos,likes,lists,clock),[p,videos,likes,lists,clock]);
  const savedIds=useMemo(()=>new Set(videos.map(v=>v.id)),[videos]);
  const pool=useMemo<Pick[]>(()=>[
    ...uploads.map(video=>({video,via:'follow' as const})),...picks.filter(t=>(t.at||0)>clock-3*day),
    ...Array.from(model.all.values()).filter(v=>model.p.tracks[v.id]?.plays||savedIds.has(v.id))
      .map(video=>({video,via:'library' as const}))
  ],[uploads,picks,model,clock,savedIds]);
  const seeds=useMemo(()=>{
    const choices=focus.length ? focus : home && o.home ?
      [...model.all.values()].sort((a,b)=>(model.weights.get(b.id)||0)-(model.weights.get(a.id)||0)): [];
    const seen=new Set<string>();
    return choices.filter(v=>{
      const a=artistKey(v);
      if(!a||seen.has(a)||!allowed(v,p)||!music(v))return false;
      seen.add(a);return true;
    }).slice(0,4);
  },[focus,model,home,o.home,p]);
  const publish=useCallback((rows:Pick[])=>setPicks(old=>{
    const seen=new Set<string>();
    return [...rows,...old].filter(t=>{
      const key=t.video.id+':'+t.seed;
      if(seen.has(key))return false;
      seen.add(key);return true;
    }).slice(0,240);
  }),[]);
  useEffect(()=>cache(picks),[picks]);
  const lastRefresh=useRef(0);
  const reset=useRef(p.reset);
  useEffect(()=>{
    if(reset.current!==p.reset){setPicks([]);reset.current=p.reset;}
  },[p.reset]);
  const seedKey=seeds.map(v=>v.id).join('|');
  useEffect(()=>{
    setLoading(false);
    if(busy||!seedKey||!navigator.onLine)return;
    const ctrl=new AbortController();
    const forced=lastRefresh.current!==refresh;
    lastRefresh.current=refresh;
    const timer=setTimeout(async()=>{
      setLoading(true);
      for(const v of seeds){
        if(ctrl.signal.aborted) return;
        if(!forced && picks.some(i=>i.seed===artist(v)&&(i.at||0)>Date.now()-6*3600000)) continue;
        await discover(v,ctrl.signal,publish,model.links.get(artistKey(v))||new Set());
      }
      if(!ctrl.signal.aborted)setLoading(false);
    },350);
    return ()=>{clearTimeout(timer);ctrl.abort();};
  },[busy,seedKey,refresh,clock,p.reset,publish]);

  const week=monday(new Date(clock));
  const fresh=useMemo(()=>{
    const heard=new Set([...model.all.values()].filter(v=>p.tracks[v.id]?.plays).map(recording));
    return rank(model,pool.filter(i=>i.via!=='library'&&!heard.has(recording(i.video))),[],'home',30,videos);
  },[model,pool,p,videos]);
  useEffect(()=>{
    if(!o.home||!fresh.length||loading||!home||p.mix?.week===week)return;
    const timer=setTimeout(()=>setLocal(prev=>({...prev,mix:{week,at:Date.now(),tracks:fresh.map(i=>i.video)}})),2000);
    return ()=>clearTimeout(timer);
  },[week,o.home,home,loading,fresh,p.mix,setLocal]);
  const shelves=useMemo(()=>{
    if(!o.home||!home)return [];
    const eligible=(v:Video)=>allowed(v,p,clock)&&music(v);
    const library=pool.filter(i=>i.via==='library'&&eligible(i.video));
    const weekly=p.mix?.week===week?p.mix.tracks.filter(eligible).map(video=>({video,via:'related' as const,reason:'Selected for this week'})):fresh;
    const known=new Set(model.artists.keys());
    const introduced=new Set<string>();
    const newArtists=fresh.filter(i=>{
      const a=artistKey(i.video);
      if(known.has(a)||introduced.has(a))return false;
      introduced.add(a);return true;
    });
    const active=library.filter(i=>p.tracks[i.video.id]?.plays);
    const period=Math.floor(new Date(clock).getHours()/6);
    const byHour=active.filter(i=>p.tracks[i.video.id].hours[period]>=2)
      .sort((a,b)=>p.tracks[b.video.id].hours[period]-p.tracks[a.video.id].hours[period]);
    const repeat=active.filter(i=>p.tracks[i.video.id].last>clock-30*day&&p.tracks[i.video.id].plays>1)
      .sort((a,b)=>p.tracks[b.video.id].plays-p.tracks[a.video.id].plays);
    const forgotten=active.filter(i=>p.tracks[i.video.id].last<clock-30*day)
      .sort((a,b)=>p.tracks[b.video.id].plays-p.tracks[a.video.id].plays);
    const rows:{title:string;items:Pick[]}[]=[{title:'Discover Weekly',items:weekly}];
    const clustered=new Set<string>();
    const groups=[...active,...library].sort((a,b)=>(model.weights.get(b.video.id)||0)-(model.weights.get(a.video.id)||0));
    let count=0;
    for(const {video:v} of groups){
      const a=artistKey(v);
      if(clustered.has(a))continue;
      clustered.add(a);
      const mix=rank(model,pool.filter(i=>!clustered.has(artistKey(i.video))||artistKey(i.video)===a),[v],'playlist',20);
      if(mix.length<3)continue;
      rows.push({title:'Daily Mix '+(++count)+' · '+artist(v),items:mix});
      mix.forEach(i=>clustered.add(artistKey(i.video)));
      if(count===6)break;
    }
    const seed=active.sort((a,b)=>p.tracks[b.video.id].last-p.tracks[a.video.id].last)[0]?.video;
    if(seed)rows.push({title:'Because you listened to '+seed.title,items:rank(model,pool,[seed],'radio',12,[seed])});
    rows.push({title:'Artists you might like',items:newArtists},
      {title:'Release Radar',items:rank(model,pool.filter(i=>i.via==='follow'),[],'home',15)},
      {title:'On Repeat',items:repeat.slice(0,15)},
      {title:'Rediscover',items:forgotten.slice(0,15)},
      {title:'Made for this moment',items:byHour.slice(0,15)});
    return rows.filter(row=>row.items.length);
  },[model,pool,p,o.home,home,clock,week,fresh]);
  return {model,pool,shelves,publish,loading};
}
