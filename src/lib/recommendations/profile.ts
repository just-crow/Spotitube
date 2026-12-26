import type { Video } from '../../types';
import type { FollowedArtist } from '../discovery';

export const day = 86400000;
export const defaults = { home:true, smart:true, radio:true, autoplay:true, suggestions:true,
  musicOnly:true, interval:3, exploration:20 };
export type Options = typeof defaults;
export type Counter = {
  video:Video; plays:number; seconds:number; skips:number; signals:number; last:number;
  hours:number[]; shown:number;
};
type Update = {at:number; value:string | number | boolean | FollowedArtist | null};
export type Mix = {week:string; at:number; tracks:Video[]};
export type Profile = {
  reset:number; tracks:Record<string,Counter>; prefs:Record<string,Update>; mix?:Mix;
  events: string[];
};
export function empty(reset=0): Profile { return {reset, tracks:{}, prefs:{}, events:[]}; }
export function counter(video:Video):Counter {
  return {video,plays:0,seconds:0,skips:0,signals:0,last:0,hours:[0,0,0,0],shown:0};
}
export function pref(p:Profile, key:string, value:Update['value'], at=Date.now()):Profile {
  return {...p,prefs:{...p.prefs,[key]:{value,at}}};
}
export function settings(p:Profile):Options {
  return Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,p.prefs['opt:'+k]?.value ?? v])) as Options;
}
export function values<T>(p:Profile, prefix:string):Record<string,T>{
  return Object.fromEntries(Object.entries(p.prefs).filter(([k,v])=>k.startsWith(prefix)&&v.value!=null)
    .map(([k,v])=>[k.slice(prefix.length),v.value as T]));
}

type Legacy = {years:Record<string,{tracks:Record<string,{id:string; title:string; artist:string; thumb:string;
  plays:number;seconds:number;last:number;duration?:number;channelUrl?:string}>}>};
export function migrate(wrapped:Legacy, listens:{video:Video;at:number}[], videos:Video[], skips:Record<string,number>,
  blocked:Record<string,string>, channels:Record<string,string>, follows:FollowedArtist[], options:Partial<Options>={}):Profile {
  const p=empty(), known=new Map(videos.map(v=>[v.id,v]));
  for(const year of Object.values(wrapped.years)){
    for(const t of Object.values(year.tracks || {})){
      const v=known.get(t.id) ?? {id:t.id,title:t.title,author_name:t.artist,thumbnail_url:t.thumb,duration:t.duration,channel_url:t.channelUrl};
      const row=p.tracks[v.id] ??= counter(v);
      row.plays+=t.plays; row.seconds+=t.seconds; row.last=Math.max(t.last,row.last);
    }
  }
  // Wrapped absorbs the old log on its first load. Recent dates supply time of day,
  // and a lower bound for missing or pruned Wrapped rows, never a second sum.
  const recent=new Map<string,number>();
  for(const {video:v,at} of listens){
    if(!v?.id || !Number.isFinite(at)) continue;
    const row=p.tracks[v.id] ??= counter(v);
    recent.set(v.id,(recent.get(v.id)??0)+1);
    row.plays=Math.max(row.plays,recent.get(v.id)!);
    row.last=Math.max(row.last,at);
    row.hours[Math.floor(new Date(at).getHours()/6)]++;
  }
  for(const [id,value] of Object.entries(skips)){
    const v=known.get(id) ?? p.tracks[id]?.video ?? {id,title:'',author_name:'',thumbnail_url:''};
    (p.tracks[id] ??= counter(v)).skips=value;
  }
  for(const [prefix,record] of [['block:',blocked],['channel:',channels],['opt:',options]] as const)
    for(const [key,value] of Object.entries(record)) p.prefs[prefix+key]={at:1,value};
  for(const item of follows) p.prefs['follow:'+item.key]={at:item.followedAt||1,value:item};
  return p;
}

export type Signal='play'|'skip'|'more'|'search'|'replay'|'shown'|'listen'|'failed';
export function record(p:Profile, video:Video, kind:Signal, id:string, seconds=0, at=Date.now()):Profile {
  if(p.events.includes(id)) return p;
  const t=p.tracks[video.id] || counter(video);
  const row={...t,video,hours:[...t.hours]};
  if(kind==='shown') row.shown=at;
  else if(kind==='failed') return pref(p,'failed:'+video.id,at);
  else {
    row.last=at;
    if(kind==='play'){row.plays++;row.hours[Math.floor(new Date(at).getHours()/6)]++;}
    if(kind==='skip'){row.skips++;row.signals-=seconds<10?5:2;}
    if(kind==='listen'){
      row.seconds+=seconds;
      const ratio=seconds/(video.duration || Infinity);
      row.signals+=ratio>=.9?4:ratio>=.5?2:0;
    }
    if(kind==='more'||kind==='search'||kind==='replay') row.signals+=kind==='more'?8:kind==='search'?2:5;
  }
  const tracks={...p.tracks,[video.id]:row};
  if(Object.keys(tracks).length>1500){
    const old=Object.values(tracks).sort((a,b)=>Math.max(a.last,a.shown)-Math.max(b.last,b.shown));
    for(const r of old.slice(0,50)) delete tracks[r.video.id];
  }
  return {...p,tracks,events:[...p.events.slice(-199),id]};
}

// Each installation publishes only its own cumulative contribution. Re-reading
// or retrying an upsert cannot add the same device's counts twice.
export function combine(devices:Record<string,Profile>):Profile {
  const reset=Math.max(0,...Object.values(devices).map(p=>p.reset));
  const out=empty(reset);
  for(const key of Object.keys(devices).sort()){
    const p=devices[key];
    if(p.reset<reset) continue;
    for(const [id,t] of Object.entries(p.tracks)){
      const r=out.tracks[id] ??= counter(t.video);
      if(t.last>=r.last && t.video.title) r.video=t.video;
      r.plays+=t.plays; r.skips+=t.skips; r.signals+=t.signals; r.seconds+=t.seconds;
      r.shown=Math.max(r.shown,t.shown); r.last=Math.max(r.last,t.last);
      r.hours=r.hours.map((v,i)=>v+t.hours[i]);
    }
    for(const [k,v] of Object.entries(p.prefs)) if(!out.prefs[k]||out.prefs[k].at<=v.at) out.prefs[k]=v;
    if(p.mix && (!out.mix || p.mix.week>out.mix.week || (p.mix.week===out.mix.week && p.mix.at<out.mix.at))) out.mix=p.mix;
  }
  return out;
}
export function monday(date:Date){
  const d=new Date(date); d.setDate(d.getDate()-(d.getDay()+6)%7);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
