import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const plugin=runInNewContext(readFileSync(new URL('../src/index.js',import.meta.url),'utf8')+'\nglobalThis.meloxPlugin');
const id='9007199254740993';
const closed=()=>{throw Error('selected reads cannot downgrade');};
function selected(read){return {account:{id:'qishui-car'},catalogRead:read,get nativeCatalog(){return closed()},get http(){return closed()}}}
const row={id,name:'track',artists:[{id:'13',name:'artist'}],qualityKeys:['lossless'],entity:{track:{id:'9',name:'wrong'}}};
test('selected read projects only vetted row fields and binds the operation arguments',async()=>{
 const host=selected((op,args)=>{assert.equal(op,'qishui.car.search.v1');assert.deepEqual(JSON.parse(JSON.stringify(args)),{query:'x',page:2,pageSize:5});return {status:200,data:{rows:[row],hasMore:true}}});
 const r=await plugin.search(' x ',2,5,host);assert.equal(r.items[0].id,id);assert.equal(r.items[0].bestQuality,'lossless');
 assert.equal(r.hasMore,true);assert.equal(r.page,2);
});
test('invalid windows and malformed projections fail on the selected route',async()=>{
 await assert.rejects(plugin.search('x',501,5,selected(closed)),{code:'INVALID_ARGUMENT'});
 for(const bad of [{artists:{}},{qualityKeys:[{}]},{artworkUrl:'https://unexpected.example/a'},{id:2},{album:{name:'x',id:4}}]){
   await assert.rejects(plugin.search('x',1,2,selected(()=>({status:200,data:{rows:[{...row,...bad}],hasMore:false}}))),{code:'PLUGIN_ERROR'});
 }
});
test('lyrics and favorite state have disjoint ops, no retry and no fallthrough',async()=>{
 let calls=0;const read=selected((op,args)=>{calls++;assert.equal(args.id,id);
  return {status:200,data:op==='qishui.car.lyrics.v1'?{content:'[1290,100]<0,100,0>字'}:op==='qishui.car.favorite-state.v1'?{favorite:false}:closed()}});
 assert.equal((await plugin.lyrics({id},read)).lines[0].timeMs,1290);
 assert.equal(await plugin.isFavorite({id},read),false);assert.equal(calls,2);
 const empty=await plugin.lyrics({id},selected(()=>({status:200,data:{content:''}})));assert.equal(empty.lines.length,0);
 await assert.rejects(plugin.lyrics({id},selected(()=>({status:403}))),{code:'PERMISSION_DENIED'});
 await assert.rejects(plugin.isFavorite({id},selected(()=>({status:200,data:{favorite:'false'}}))),{code:'PLUGIN_ERROR'});
 await assert.rejects(plugin.lyrics({id},selected(()=>{throw {code:'CANCELLED'}})),{code:'CANCELLED'});
});

test('account profile and authentication use distinct scopes; no private fields escape',async()=>{
 const name=' Listener ',alias='a'.repeat(64),ops=[];
 const h=selected((op,args)=>{ops.push(op);assert.equal(Object.keys(args).length,0);
  return {status:200,data:{id:alias,displayName:name,extra:'ignored'}}});
 const profile=await plugin.accountSummary(h), auth=await plugin.authenticationStatus(h);
 assert.deepEqual(ops,['qishui.car.profile.v1','qishui.car.auth-status.v1']);
 assert.deepEqual(Object.keys(profile).sort(),['displayName','id','subtitle']);
 assert.equal(profile.id,alias);assert.equal(auth.type,'signedIn');assert.equal(auth.account.id,alias);
 await assert.rejects(plugin.accountSummary({account:{id:'pc'},catalogRead:closed}),{code:'LOGIN_REQUIRED'});
 await assert.rejects(plugin.authenticationStatus(selected(()=>({status:200,data:{id:'99',displayName:'wrong'}}))),{code:'PLUGIN_ERROR'});
});
test('bound collection page and playlist detail preserve ordering, counts and restrictions',async()=>{
 const summary={id,title:'saved',isEditable:false,trackCount:0,extra:'ignored'};
 const track={id:'100',title:'track',availability:'subscriptionRequired',artists:[{id:'9',name:'a'}],bestQuality:'lossless'};
 const page=items=>({items,hasMore:false,page:2,pageSize:3,total:7});
 const host=selected((op,args)=>{assert.equal(args.page,2);assert.equal(args.pageSize,3);
  if(op==='qishui.car.playlists.v1')return {status:200,data:page([summary])};
  assert.equal(op,'qishui.car.playlist-detail.v1');assert.equal(args.id,id);
  return {status:200,data:{summary,tracks:page([track,{...track,title:'duplicate row'}])}}});
 const ps=await plugin.userPlaylists(2,3,host);assert.equal(ps.items[0].trackCount,0);assert.equal(ps.items[0].extra,undefined);
 const pd=await plugin.playlistDetail(id,2,3,host);assert.equal(pd.tracks.items[1].title,'duplicate row');assert.equal(pd.tracks.items[0].availability,'subscriptionRequired');
 const reply=data=>selected(()=>({status:200,data}));
 await assert.rejects(plugin.playlistDetail('10',2,3,reply({summary,tracks:page([])})),{code:'CONFLICT'});
 await assert.rejects(plugin.userPlaylists(1,3,reply(page([]))),{code:'PLUGIN_ERROR'});
 await assert.rejects(plugin.userPlaylists(0,3,selected(closed)),{code:'INVALID_ARGUMENT'});
 await assert.rejects(plugin.userPlaylists(2,3,reply(page([{...summary,isEditable:true}]))),{code:'PLUGIN_ERROR'});
 await assert.rejects(plugin.playlistDetail(id,2,3,reply({summary,tracks:page([{...track,artworkUrl:'https://bad.test/art'}])})),{code:'PLUGIN_ERROR'});
 await assert.rejects(plugin.userPlaylists(2,3,selected(()=>({status:403}))),{code:'PERMISSION_DENIED'});
});
