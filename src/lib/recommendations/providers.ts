import type { Video } from '../../types';
import {discoveryRelated, discoverySearch} from '../platform';
import {artist,clean,music,type Pick} from './engine';
import {read,write} from '../storage';
import {day} from './profile';

let nextLookup=0;
async function json(url:string, signal:AbortSignal){
  signal.throwIfAborted();
  const controller=new AbortController();
  const stop=()=>controller.abort();
  const timer=setTimeout(stop,5500);
  signal.addEventListener('abort',stop,{once:true});
  try {
    const response=await fetch(url,{signal:controller.signal,credentials:'omit'});
    if(!response.ok)throw Error('Metadata unavailable');
    return await response.json();
  }finally{clearTimeout(timer); signal.removeEventListener('abort',stop);}
}
async function similar(name:string,signal:AbortSignal):Promise<string[]>{
  if(!name||signal.aborted||nextLookup>Date.now())return [];
  nextLookup=Date.now()+1500;
  const artists=await json('https://musicbrainz.org/ws/2/artist/?fmt=json&limit=3&query='+encodeURIComponent('artist:"'+name.replace(/"/g,'')+'"'),signal);
  const id=artists.artists?.find((a:{name:string})=>clean(a.name)===clean(name))?.id;
  if(!id||signal.aborted)return [];
  const rows=await json('https://api.listenbrainz.org/1/lb-radio/artist/'+encodeURIComponent(id)+'?mode=medium&max_similar_artists=12&max_recordings_per_artist=2&pop_begin=0&pop_end=100',signal);
  return Object.values(rows as Record<string,{similar_artist_name:string}[]>)
    .map(r=>r[0]?.similar_artist_name).filter(a=>a && clean(a)!==clean(name));
}
export async function discover(seed:Video, signal:AbortSignal, publish:(items:Pick[])=>void,
  neighbours:Set<string>, musicOnly=true){
  const name=artist(seed);
  if(!name||signal.aborted||!navigator.onLine)return;
  const send=(videos:Video[],via:Pick['via'])=>{
    if(signal.aborted)return;
    const items=videos.filter(v=>v && v.id!==seed.id && (!musicOnly||music(v))).slice(0,18)
      .map(video=>({video,via,seed:name,at:Date.now()}));
    if(items.length) publish(items);
  };
  const relation=discoveryRelated(seed).then(rows=>{send(rows,'related');return rows;}).catch(()=>[] as Video[]);
  const matches=similar(name,signal).catch(()=>[]);
  const catalog=discoverySearch(name).then(rows=>send(rows,'artist')).catch(()=>{});
  const [related,names]=await Promise.all([relation,matches,catalog]);
  if(signal.aborted)return;
  // A second observation must support a ListenBrainz connection.
  const other=names.find(a=>neighbours.has(clean(a))||related.some(v=>music(v)&&clean(artist(v))===clean(a)));
  if(other) await discoverySearch(other).then(rows=>send(rows.filter(v=>clean(artist(v))===clean(other)),
    neighbours.has(clean(other))?'similar':'related')).catch(()=>{});
}
export function cachedPicks():Pick[]{
  return read<Pick[]>('spotitube-picks-v1',[]).filter(i=>i.at && i.at>Date.now()-day*3 && i.video?.id);
}
export function cache(items:Pick[]){write('spotitube-picks-v1',items.slice(0,240));}
