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
