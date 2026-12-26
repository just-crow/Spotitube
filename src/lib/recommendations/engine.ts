import type {Entry,Video,Playlist} from '../../types';
import {day,settings,type Profile} from './profile.ts';
export type Pick = {video:Video; via:'library'|'artist'|'related'|'follow'|'similar'; seed?:string; at?:number; reason?:string};
export type Context = 'home'|'radio'|'playlist'|'autoplay';
export const clean=(s='')=>s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export function artist(v:Video){
  const title=v.title.split(/\s+[-–—|]\s+/);
  return (title.length>1?title[0]:v.author_name||'').replace(/\s*(?:- Topic|VEVO|Official(?: Music)?)$/i,'').trim();
}
export const artistKey=(v:Video)=>clean(artist(v));
export function recording(v:Video){
  const name=v.title.replace(/^.*?\s+[-–—|]\s+/,'').replace(/\b(official|music video|audio|video|lyrics?|visualizer|hd|4k|explicit)\b/gi,'');
  return artistKey(v)+'/'+clean(name);
}
export function music(v:Video){
  return Boolean(v.id && v.title && v.author_name) && (!v.duration || (v.duration>=50 && v.duration<=900)) &&
    !/\b(podcast|interview|shorts|reaction|reacts to|vlog|full album|compilation|best of|tutorial|news|trailer|prank|gameplay|intervju|emisija|najbolji hitovi|full movie|episode|highlights)\b/i.test(v.title);
}
export function allowed(v:Video,p:Profile,now=Date.now()){
  const channel=(v.channel_url||v.channel_id||'').split(/[?#]/)[0].replace(/\/$/,'');
  return !p.prefs['block:'+v.id]?.value && !p.prefs['channel:'+channel]?.value &&
    !p.prefs['artist:'+artistKey(v)]?.value && !p.prefs['song:'+recording(v)]?.value &&
    (p.tracks[v.id]?.skips||0)<3 && Number(p.prefs['failed:'+v.id]?.value||0)<now-day;
}
export function affinity(p:Profile, library:Video[], likes:string[], lists:Playlist[], now=Date.now()){
  const all=new Map<string,Video>();
  for(const t of Object.values(p.tracks)) if(t.video.title) all.set(t.video.id,t.video);
  for(const v of library) all.set(v.id,v);
  const liked=new Set(likes), saved=new Set(lists.flatMap(l=>l.ids));
  const weights=new Map<string,number>(),artists=new Map<string,number>(),links=new Map<string,Set<string>>();
  for(const v of all.values()){
    const t=p.tracks[v.id],age=(now-(t?.last||0))/day;
    const decay=age<7?1:age<30?.75:age<90?.45:.2;
    const learned=t?(2*Math.log1p(t.plays)+Math.log1p(t.seconds/120)+Math.sign(t.signals)*Math.sqrt(Math.abs(t.signals))*1.5-t.skips)*decay:0;
    const w=learned+(liked.has(v.id)?8:0)+(saved.has(v.id)?6:0);
    weights.set(v.id,w);
    const a=artistKey(v);
    if(a) artists.set(a,(artists.get(a)||0)+Math.max(-3,w));
  }
  for(const [key,change] of Object.entries(p.prefs)){
    if(key.startsWith('follow:')&&typeof change.value==='object'&&change.value){
      const a=clean(change.value.name);
      artists.set(a,(artists.get(a)||0)+10);
    }
  }
  const link=(a:string,b:string)=>{
    if(!a||!b||a===b) return;
    if(!links.has(a))links.set(a,new Set());
    links.get(a)!.add(b);
  };
  // Bound work on huge playlists and learn only from neighbours in a session.
  for(const list of lists){
    const names=[...new Set(list.ids.map(id=>all.get(id)).filter(Boolean).map(v=>artistKey(v!)))];
    names.forEach((a,i)=>names.slice(Math.max(0,i-8),i+9).forEach(b=>link(a,b)));
  }
  const recent=Object.values(p.tracks).filter(t=>t.plays).sort((a,b)=>b.last-a.last);
  recent.forEach((t,i)=>{
    const next=recent[i+1];
    if(next && t.last-next.last<20*60000){
      link(artistKey(t.video),artistKey(next.video));link(artistKey(next.video),artistKey(t.video));
    }
  });
  return {all,weights,artists,links,p,now};
}
export type Model=ReturnType<typeof affinity>;
const variant=/\b(karaoke|slowed|sped up|nightcore|instrumental|8d|cover|reverb)\b/i;
export function rank(model:Model,pool:Pick[],context:Video[]=[],kind:Context='home',limit=30,exclude:Video[]=[],salt=0){
  const {p,weights,artists,links,now}=model,options=settings(p);
  const ids=new Set(exclude.map(v=>v.id)), seen=new Set(exclude.map(recording));
  const focus=new Set(context.map(artistKey).filter(Boolean));
  const adjacent=new Set([...focus].flatMap(a=>[...(links.get(a)||[])]));
  const contextual=kind!=='home' && focus.size>0;
  const scored: {pick:Pick;score:number;artist:string;token:string}[]=[];
  for(const pick of pool){
    const v=pick.video;
    if(ids.has(v.id)||!allowed(v,p,now)||(!music(v)&&(kind!=='radio'||options.musicOnly))) continue;
    const a=artistKey(v),token=recording(v);
    if(seen.has(token))continue;
    const same=focus.has(a), related=adjacent.has(a), seed=pick.seed&&focus.has(clean(pick.seed));
    const t=p.tracks[v.id],familiar=(artists.get(a)||0)>0;
    if(contextual && !(same||related||seed))continue;
    // Similarity data alone is weak evidence. Require another local connection.
    if(pick.via==='similar' && !same&&!related&&!familiar&&!links.get(clean(pick.seed))?.has(a)) continue;
    const direct=weights.get(v.id)||0;
    const spacing=t?.shown && now-t.shown<3*day ? 14:0;
    const freshness=t?.plays ? Math.min(10,Math.max(0,(now-t.last)/day)) : 12;
    let hash=salt+Math.floor(now/day);
    for(const c of v.id) hash=Math.imul(hash^c.charCodeAt(0),16777619);
    const variety=(hash>>>0)/4294967296 * (familiar?6:options.exploration);
    const score=(same?32:related?25:seed?20:0)+Math.min(20,Math.sqrt(Math.max(0,artists.get(a)||0))*4)
      + Math.min(15,direct) + (pick.via==='related'||pick.via==='follow'?12:0)+freshness+variety-spacing
      - (variant.test(v.title)&&!context.some(c=>variant.test(c.title))?28:0)
      - (t?.plays && now-t.last<day?12:0) + (v.duration?4:0);
    const reason=same?'By an artist in this selection':related?'You often listen to these artists together':
      pick.via==='follow'?'From an artist you follow':pick.seed?'Found through '+pick.seed:
      direct>=6?'From your favorites and playlists':t?.plays?'Based on your listening history':'From your library';
    scored.push({pick:{...pick,reason},artist:a,score,token});
  }
  scored.sort((a,b)=>b.score-a.score);
  const result:Pick[]=[],counts=new Map<string,number>();
  let last='';
  const cap=Math.max(2,Math.ceil(limit/4));
  while(result.length<limit && scored.length){
    const index=scored.findIndex(s=>s.artist!==last && (counts.get(s.artist)||0)<cap && !seen.has(s.token)&&!ids.has(s.pick.video.id));
    if(index<0)break;
    const [s]=scored.splice(index,1);
    last=s.artist;counts.set(last,(counts.get(last)||0)+1);seen.add(s.token);ids.add(s.pick.video.id);result.push(s.pick);
  }
  return result;
}
export function smartQueue(queue:Entry[],current:string,picks:Pick[],interval:number,key:()=>string){
  const index=queue.findIndex(e=>e.key===current);
  if(index<0||!picks.length)return queue;
  const result:Entry[]=[];
  const used=new Set(queue.map(e=>recording(e.video)));
  let count=0,n=0;
  for(const [i,e] of queue.entries()){
    result.push(e);
    if(e.origin==='smart'){count=0;continue;}
    if(e.manual||e.recommended)continue;
    if(++count<interval)continue;
    count=0;
    if(i<index||queue[i+1]?.origin==='smart'||queue[i+1]?.manual)continue;
    while(picks[n] && used.has(recording(picks[n].video)))n++;
    const pick=picks[n++];
    if(!pick)continue;
    used.add(recording(pick.video));
    result.push({key:key(),video:pick.video,origin:'smart',recommended:true,reason:pick.reason});
  }
  return result.length===queue.length?queue:result;
}
