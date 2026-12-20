import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
const plugin=vm.runInNewContext(readFileSync(new URL('../src/index.js',import.meta.url),'utf8')+'\nglobalThis.meloxPlugin');
test('car projection preserves order, repeated IDs, owner and tier without host calls',async()=>{
  const row={base_info:{id:'19',name:'Title',duration_ms:45678},commerce_info:{quality_map:{hi_res:{}}}};
  const tracks=await plugin.sessionTracks([row,{track_entity:row}]);
  assert.equal(tracks.items.length,2);assert.equal(tracks.items[1].id,'19');assert.equal(tracks.items[0].bestQuality,'hiResolution');
  const {items:[pl]}=await plugin.sessionPlaylists([{base_info:{id:'23',owner_id:'99',title:'Test',type:1}}]);
  assert.equal(pl.creatorId,undefined);assert.equal(pl.collectionType,1);assert.equal(pl.isEditable,false);
});
test('car collect and cancel are distinct single-track operations',async()=>{
  for (const value of [true,false]) {
    const plan=await plugin.sessionFavorite('19',value);
    assert.equal(plan.operation,value?'collect':'cancelCollect');
    assert.deepEqual(JSON.parse(plan.payload),{media:[{id:'19',type:'track'}],...(value?{scene:'',collect_action:1}:{})});
  }
  await assert.rejects(plugin.sessionFavorite('19,20',true));
});
test('car KRC splits long gaps and preserves existing LRC without network',async()=>{
  const krc='[1200,3700]<0,300,0>一<310,300,0>起<2600,250,0>听';
  assert.equal((await plugin.sessionLyrics(krc)).lrc,'[00:01.20]一起\n[00:03.80]听');
  assert.equal((await plugin.sessionLyrics('[00:21.50]LRC')).lrc,'[00:21.50]LRC');
  assert.equal((await plugin.sessionLyrics('bad input')).lrc,'');
});
