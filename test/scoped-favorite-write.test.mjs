import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const plugin=runInNewContext(readFileSync(new URL('../src/index.js',import.meta.url),'utf8')+'\nglobalThis.meloxPlugin');
const id='9007199254740993', absent=()=>{throw Error('no alternative dispatch')};
const context=mutate=>({account:{id:'qishui-car'},catalogMutate:mutate,get nativeCatalog(){return absent()},get http(){return absent()},get catalogRead(){return absent()}});
test('one original target and boolean only; affirmative receipt required for success',async()=>{
 for(const action of [false,true]){
  let calls=0;const host=context((op,args)=>{calls++;assert.equal(op,'qishui.car.favorite-write.v1');
   assert.deepEqual(JSON.parse(JSON.stringify(args)),{id,favorite:action});
   return {status:200,data:{id,favorite:action,committed:true}};});
  assert.equal(await plugin.setFavorite({id,irrelevant:'excluded'},action,host),undefined);assert.equal(calls,1);
 }
});
test('denial, stale session, wrong receipt, lost result have no retry or fallback',async()=>{
 for(const [answer,code] of [
  [{status:403},'PERMISSION_DENIED'],[{status:409},'CONFLICT'],[{status:202},'NETWORK_REQUEST_FAILED'],
  [{status:200,data:{id:'12',favorite:true,committed:true}},'CONFLICT'],
  [{status:200,data:{id,favorite:false,committed:true}},'CONFLICT'],
  [{status:200,data:{id,favorite:true}},'CONFLICT'],[{},'PLUGIN_ERROR']]){
  let calls=0;await assert.rejects(plugin.setFavorite({id},true,context(()=>{calls++;return answer})),{code});assert.equal(calls,1);
 }
 let calls=0;await assert.rejects(plugin.setFavorite({id},true,context(()=>{calls++;throw {code:'CANCELLED'}})),{code:'CANCELLED'});assert.equal(calls,1);
 await assert.rejects(plugin.setFavorite({id},true,context(null)),{code:'UNSUPPORTED_OPERATION'});
});
test('invalid input and foreign account cannot reach the write interface',async()=>{
 await assert.rejects(plugin.setFavorite({id:'bad'},true,context(absent)),{code:'INVALID_ARGUMENT'});
 await assert.rejects(plugin.setFavorite({id},'true',context(absent)),{code:'INVALID_ARGUMENT'});
 await assert.rejects(plugin.setFavorite({id},true,{account:{id:'pc'},get catalogMutate(){return absent()}}),{code:'LOGIN_REQUIRED'});
});
