import {test} from 'node:test';
import assert from 'node:assert/strict';
import {affinity,rank,smartQueue,recording} from '../../src/lib/recommendations/engine.ts';
import {combine,empty,migrate,pref,record,settings} from '../../src/lib/recommendations/profile.ts';

const video=(id,name,track='Track',duration=200)=>({id,title:name+' - '+track,author_name:name,thumbnail_url:'',duration});
const wrap=(video,via='related',seed)=>({video,via,seed});

test('legacy recent plays supply missing data and do not double-count Wrapped',()=>{
  const v=video('1','Example');
  const legacy={years:{'2026':{tracks:{1:{id:'1',title:v.title,artist:'Example',thumb:'',seconds:180,plays:3,last:20}}}}};
  const result=migrate(legacy,[{video:v,at:20},{video:v,at:10}],[v],{1:2},{},{},[]);
  assert.equal(result.tracks[1].plays,3);
  assert.equal(result.tracks[1].seconds,180);
  assert.equal(result.tracks[1].skips,2);
});
test('sync replaces each device contribution, merges removals and honors a reset',()=>{
  const v=video('1','Example');
  const phone=record(empty(),v,'play','event',0,1000);
  assert.strictEqual(record(phone,v,'play','event',0,1000),phone);
  const desktop=record(empty(),v,'play','another',0,2000);
  const a=pref(phone,'block:1','Hidden',3000);
  const b=pref(desktop,'block:1',null,4000);
  const p=combine({phone:a,desktop:b});
  assert.equal(p.tracks[1].plays,2);
  assert.equal(p.prefs['block:1'].value,null);
  assert.equal(combine({phone:a,desktop:empty(5000)}).tracks[1],undefined);
  assert.equal(settings(empty()).interval,3);
});
test('rank rejects duplicate uploads, podcasts, blocked recordings and unsupported similarities',()=>{
  const seed=video('1','First','Seed'), known=video('2','Second','Known');
  const good=video('3','Second','Discovery');
  const duplicate=video('4','Second','Discovery (Official Audio)');
  const blocked=video('5','Third','Blocked');
  const unrelated=video('6','Unrelated','Different');
  const podcast=video('7','Second','Interview');
  const p=pref(empty(),'song:'+recording(blocked),'Blocked');
  const model=affinity(p,[seed,known],['1'],[{id:'l',name:'List',ids:['1','2']}]);
  const picks=rank(model,[wrap(good),wrap(duplicate),wrap(blocked),wrap(unrelated,'similar','First'),wrap(podcast)],
    [seed],'playlist',10,[seed]);
  assert.equal(picks.length,1);
  assert.equal(recording(picks[0].video),recording(good));
});
test('Smart Shuffle keeps current position and manual pins, with no duplicate suggestion',()=>{
  const rows=Array.from({length:7},(_,i)=>({key:String(i),video:video(String(i),'Band','Song '+i)}));
  const picks=[wrap(video('a','New','A')),wrap(video('b','New','B'))];
  const next=smartQueue(rows,'0',picks,3,()=> 'new-'+Math.random());
  assert.deepEqual(next.filter(i=>i.recommended).map(i=>i.video.id),['a','b']);
  assert.equal(next[3].video.id,'a');
  assert.equal(next[7].video.id,'b');
  assert.deepEqual(next.filter(i=>!i.recommended),rows);
  const withPinned=[...rows.slice(0,3),{key:'manual',video:video('p','Pinned'),manual:true},...rows.slice(3)];
  assert.equal(smartQueue(withPinned,'2',picks,3,()=> 'rec')[3].key,'manual');
});
