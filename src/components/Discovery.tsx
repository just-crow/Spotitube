import type {Pick} from '../lib/recommendations/engine';
import {artist} from '../lib/recommendations/engine';
import type {useTaste} from '../hooks/useTaste';
import {Cover} from './Cover';
import {Icon} from './Icon';
import './discovery.css';

type Shelf={title:string;items:Pick[]};
export function DiscoveryShelves({shelves,open,play,details}:{
  shelves:Shelf[];open:(s:Shelf)=>void;play:(s:Shelf,i:number)=>void;details:(item:Pick)=>void
}){
  return <>{shelves.map(s=><section key={s.title} className="shelf taste-shelf">
    <div className="shelf-head"><button type="button" className="taste-heading" onClick={()=>open(s)}>
      <span>{s.title}</span><Icon name="chevron-right" size={17}/></button>
      <button type="button" className="text-link" onClick={()=>play(s,0)}>Play all</button></div>
    <div className="taste-scroll">{s.items.slice(0,10).map((item,index)=><div className="taste-card" key={item.video.id}>
      <button className="taste-cover" type="button" onClick={()=>play(s,index)}>
        <Cover src={item.video.thumbnail_url} className="taste-art"/>
        <strong>{s.title==='Artists you might like'?artist(item.video):item.video.title}</strong>
        <small>{s.title==='Artists you might like'?item.video.title:item.video.author_name}</small>
      </button>
      <button type="button" className="taste-detail" aria-label={'Options for '+item.video.title} onClick={()=>details(item)}>•••</button>
    </div>)}</div>
  </section>)}</>;
}
export function DiscoverySettings({taste}:{taste:ReturnType<typeof useTaste>}){
  const {options,option,profile}=taste;
  return <section className="settings-card">
    <h2>Recommendations</h2>
    <p className="settings-empty">{taste.status}</p>
    {([['home','Personalized Home'],['radio','Song Radio'],['smart','Smart Shuffle'],['suggestions','Playlist suggestions']] as const)
      .map(([k,label])=><label key={k} className="setting-row"><span>{label}</span>
      <input type="checkbox" checked={options[k]} onChange={e=>option(k,e.target.checked)}/></label>)}
    <label className="setting-row"><span>Discovery</span>
      <select value={options.exploration} onChange={e=>option('exploration',+e.target.value)}>
        <option value="6">Familiar</option><option value="20">Balanced</option><option value="36">Adventurous</option>
      </select>
    </label>
    <label className="setting-row"><span>Smart Shuffle frequency</span>
      <select value={options.interval} onChange={e=>option('interval',+e.target.value)}>
        {[1,2,3,4,5].map(n=><option key={n} value={n}>Every {n} {n===1?'song':'songs'}</option>)}
      </select>
    </label>
    <details><summary className="setting-row">Followed artists ({taste.follows.length})</summary>
      {taste.follows.map(item=><div className="setting-row" key={item.key}><span>{item.name}</span>
        <button className="secondary" onClick={()=>taste.change('follow:'+item.key,null)}>Unfollow</button></div>)}
    </details>
    {Object.entries(profile.prefs).filter(([k,v])=>v.value && /^(artist|song):/.test(k)).map(([k,v])=>
      <div className="setting-row" key={k}><span>{String(v.value)}<small>Hidden {k.split(':')[0]}</small></span>
        <button className="secondary" onClick={()=>taste.change(k,null)}>Unhide</button></div>)}
    <p className="settings-empty">Discovery checks artist names with MusicBrainz and ListenBrainz. Your profile stays on this device or syncs to your signed-in account.</p>
    <button className="secondary" onClick={()=>{if(window.confirm('Reset learned preferences, hidden artists, follows, mixes and recommendation settings across your account? Your playlists, likes and Wrapped stay intact.'))taste.reset();}}>Reset recommendation profile</button>
  </section>;
}
