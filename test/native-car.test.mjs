import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), context);
const plugin = context.meloxPlugin;

test('car media returns only the original resource reference, without HTTP or quality claims', async () => {
  const id = '9007199254740993';
  const host = {account:{id:'qishui-car'}, http:{request(){throw Error('should not call HTTP');}}};
  for (const method of ['resolvePlayback', 'resolveDownload']) {
    const result = await plugin[method]({id, availability:'playable'}, 'lossless', host);
    assert.equal(JSON.stringify(result), JSON.stringify({type:'nativeAccountMedia', id}));
    for (const availability of ['previewOnly', 'unavailable']) {
      assert.equal((await plugin[method]({id, availability}, 'standard', host)).type, 'unavailable');
    }
    assert.equal((await plugin[method]({id:'0/other'}, 'standard', host)).type, 'unavailable');
  }
});

test('car library uses one bound host call without forwarding caller parameters', async () => {
  const response = {bound:true};
  const calls = [];
  const host = {account:{id:'qishui-car'}, nativeCatalog:{library(...args){calls.push(args); return response;}}};
  for (const [method, args] of Object.entries({accountSummary:[], authenticationStatus:[], userPlaylists:[1,30], playlistDetail:['21',1,30]})) {
    assert.equal(await plugin[method](...args, host), response);
  }
  assert.deepEqual(calls, [[], [], [], []]);
});

test('car favorites are call-bound, preserve large IDs, and never retry a failed mutation', async () => {
  const id = '9007199254740993';
  const requests = [];
  const host = {account:{id:'qishui-car'}, nativeCatalog:{
    library(...args) { assert.deepEqual(args, []); return false; },
    favorite(plan) { requests.push(JSON.parse(JSON.stringify(plan))); return null; },
  }};
  assert.equal(await plugin.isFavorite({id}, host), false);
  for (const favorite of [true, false]) {
    assert.equal(await plugin.setFavorite({id, owner:'untrusted'}, favorite, host), undefined);
  }
  assert.deepEqual(requests, [{id, favorite:true}, {id, favorite:false}]);
  for (const account of [null, {id:'pc-slot'}]) {
    await assert.rejects(plugin.isFavorite({id}, {...host, account}), {code:'LOGIN_REQUIRED'});
    await assert.rejects(plugin.setFavorite({id}, false, {...host, account}), {code:'LOGIN_REQUIRED'});
  }
  for (const track of [{id:123}, {id:'21/22'}]) {
    await assert.rejects(plugin.setFavorite(track, true, host), {code:'INVALID_ARGUMENT'});
  }
  await assert.rejects(plugin.setFavorite({id}, 'false', host), {code:'INVALID_ARGUMENT'});
  let attempts = 0;
  await assert.rejects(plugin.setFavorite({id}, false, {...host, nativeCatalog:{favorite() {
    attempts++;
    throw Error('result unknown');
  }}}), /result unknown/);
  assert.equal(attempts, 1);
  assert.equal(requests.length, 2);
});

test('reviewed guest car lyrics convert KRC without sending the track twice or using a PC session', async () => {
  let reads = 0;
  const host = {
    account: null,
    nativeCatalog:{qishuiLyrics(...args){ assert.deepEqual(args, []); reads++; return '[1290,200]<0,100,0>你<100,100,0>好'; }},
    http:{request(){ throw Error('the SEO fallback should not run for a populated car lyric'); }},
  };
  const result = await plugin.lyrics({id:'9007199254740993'}, host);
  assert.equal(result.lines[0].timeMs, 1290);
  assert.equal(result.lines[0].text, '你好');
  assert.equal(reads, 1);
  await assert.rejects(plugin.lyrics({id:'19'}, {...host, nativeCatalog:{qishuiLyrics(){throw {code:'CANCELLED'};}}}), {code:'CANCELLED'});
});

test('reviewed car search maps public tracks and keeps the continuation on the bound route', async () => {
  const id = '9007199254740993';
  let calls = 0;
  const host = {nativeCatalog:{qishuiSearch(...args) {
    assert.deepEqual(args, []);
    calls++;
    return {rows:[{id, name:'匿名车机', duration_ms: 3200, artists:[{id:'20',name:'歌手'}], qualityKeys:['lossless'],
      artworkUrl:'https://p3.douyinpic.com/aweme/720x720/test.jpeg'}], hasMore:true};
  }}, http:{request() { throw Error('must not fall back to PC'); }}};
  const result = await plugin.search(' 车机 ', 2, 5, host);
  assert.equal(calls, 1);
  assert.equal(result.page, 2);
  assert.equal(result.pageSize, 5);
  assert.equal(result.hasMore, true);
  assert.equal(result.items[0].id, id);
  assert.equal(result.items[0].bestQuality, 'lossless');
  assert.equal(result.items[0].durationMs, 3200);
  assert.match(result.items[0].artworkUrl, /^https:\/\/p3\.douyinpic\.com\//);
  await assert.rejects(plugin.search('车机', 3, 5, {...host, nativeCatalog:{qishuiSearch(){throw {code:'NOT_FOUND'};}}}), {code:'NOT_FOUND'});
});
