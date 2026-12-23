import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), context);
const plugin = context.meloxPlugin;
function host(handler) {
  const state = new Map();
  return {
    storage: {get: async key => state.get(key) ?? null, set: async (key, value) => state.set(key, value)},
    http: {request: async request => ({status: 200, body: JSON.stringify(handler(new URL(request.url)))})},
  };
}
test('pagination preserves the rest of an upstream batch', async () => {
  const mock = host(url => ({tracks: (url.searchParams.get('cursor') === '0' ? ['1', '2'] : ['3']).map(id => ({id, name: id})), has_more: true, next_cursor: 'next'}));
  for (let page = 1; page <= 3; page++) {
    const result = await plugin.search('song', page, 1, mock);
    assert.equal(result.items[0].id, String(page));
    assert.equal(result.hasMore, page < 3);
  }
});
test('timestamped lyrics retain their milliseconds', async () => {
  const result = await plugin.lyrics({id: '1'}, host(() => ({lyric: {content: '[00:01.25]Line'}})));
  assert.equal(result.lines[0].timeMs, 1250);
});
test('preview streams retain their preview status and encrypted variants remain unavailable', async () => {
  const video = {video_duration: 20, video_list: [{main_url: 'https://audio.douyinvod.com/sample.m4a', video_meta: {vtype: 'm4a'}}]};
  const resolve = model => plugin.resolvePlayback({id: '1', durationMs: 180000}, 'standard', host(() => ({track_player: {video_model: model}})));
  assert.equal((await resolve(video)).type, 'preview');
  assert.equal((await resolve({...video, spade_a: 'encrypted'})).type, 'unavailable');
});


test('search retains native resource IDs and advertised audio quality', async () => {
  const result = await plugin.search('song', 1, 10, host(() => ({ tracks: [{
    id: '9007199254740993', name: 'Song', artists: [{ id: '2', name: 'Artist' }],
    album: { id: '3', name: 'Album' }, bitrate: 320, is_playable: false,
  }] })));
  const track = result.items[0];
  assert.equal(track.id, '9007199254740993');
  assert.equal(track.artists[0].id, '2');
  assert.equal(track.album.id, '3');
  assert.equal(track.bestBitrate, 320000);
  assert.equal(track.bestQuality, 'high');
  assert.equal(track.availability, 'unknown');
});


test('interleaved searches keep separate continuation cursors', async () => {
  const mock = host(url => {
    const query = url.searchParams.get('q');
    const cursor = url.searchParams.get('cursor');
    if (cursor === '0') return { tracks: [{id: '1', name: query}], has_more: true, next_cursor: `next-${query}` };
    assert.equal(cursor, `next-${query}`);
    return { tracks: [{id: '2', name: query}] };
  });
  await plugin.search('alpha', 1, 10, mock);
  await plugin.search('beta', 1, 10, mock);
  assert.equal((await plugin.search('alpha', 2, 10, mock)).items[0].title, 'alpha');
  assert.equal((await plugin.search('beta', 2, 10, mock)).items[0].title, 'beta');
  await assert.rejects(plugin.search('gamma', 2, 10, mock), { code: 'NOT_FOUND' });
});

test('lyrics preserve multiple legacy timestamps and plain text fallback', async () => {
  const lyric = content => plugin.lyrics({id: '1'}, host(() => ({lyric: {content}})));
  const timed = await lyric('[ar:Artist]\n  [00:01:25][00:03.50]Line');
  assert.equal(timed.lines.length, 2);
  assert.equal(timed.lines[0].timeMs, 1250);
  assert.equal(timed.lines[0].durationMs, 2250);
  assert.equal(timed.lines[1].timeMs, 3500);
  const plain = await lyric('[ar:Artist]\n First line\nSecond line');
  assert.equal(plain.isUnsynchronized, true);
  assert.deepEqual(Array.from(plain.lines, line => [line.timeMs, line.text]), [[0, 'First line'], [0, 'Second line']]);
});

test('public full playback retains selected bitrate and signed URL expiry', async () => {
  const model = {video_duration: 180, video_list: [128000, 320000].map(bitrate => ({
    main_url: `https://audio.douyinvod.com/${bitrate}.m4a`, video_meta: {vtype: 'm4a', bitrate},
  }))};
  const resolve = quality => plugin.resolvePlayback({id: '1', durationMs: 180000}, quality,
    host(() => ({track_player: {video_model: model, expire_at: 1793000000}})));
  const standard = await resolve('standard');
  const high = await resolve('lossless');
  assert.equal(standard.bitrate, 128000);
  assert.equal(high.bitrate, 320000);
  assert.equal(high.actualQuality, 'high');
  assert.equal(high.expiresAtEpochMs, 1793000000000);
});

test('account and private playlist calls are scoped to the PC origin; catalog stays anonymous', async () => {
  const mock = host(() => ({}));
  assert.equal((await plugin.authenticationStatus(mock)).type, 'signedOut');
  mock.account = {id: 'opaque'};
  mock.http.request = async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.qishui.com');
    assert.equal(request.headers.Cookie, undefined);
    assert.equal(request.credential, url.pathname.startsWith('/luna/pc/me') ? 'active' : undefined);
    return {status: 200, body: JSON.stringify({my_info: {id: '7', nickname: 'user'}, playlists: [
      {id: '1', title: 'First'}, {id: '2', title: 'Second'},
    ]})};
  };
  assert.equal((await plugin.authenticationStatus(mock)).account.id, '7');
  assert.equal((await plugin.userPlaylists(2, 1, mock)).items[0].id, '2');
  await plugin.search('Song', 1, 20, mock);
  mock.http.request = async () => ({status: 401, body: ''});
  assert.equal((await plugin.authenticationStatus(mock)).type, 'expired');
});

test('guest catalog preserves native boolean availability for textual false', async () => {
  const flags = [false, 'false', 'FALSE', true, 'true', 'no', null, 0, undefined];
  const r = await plugin.search('mixed rows', 1, 10, host(() => ({ tracks: flags.map((flag, n) => ({
    id: String(1+n), name: 'Song', is_playable: flag
  })) })));
  assert.deepEqual(Array.from(r.items, t => t.availability),
    ['unknown','unknown','unknown','playable','playable','playable','playable','playable','playable']);
});

test('guest PC search keeps the first metadata row and resumes a nonblank alternate cursor', async () => {
  const cursors=[];
  const client=host(url=>{
    const cursor=url.searchParams.get('cursor'); cursors.push(cursor);
    return cursor==='0' ? {result_groups:[{data:[{entity:{track:{id:'11',name:'First'}}},
      {id:'11',name:'Wrong'}, {id:'12',name:'Second'}]}],has_more:'TRUE',next_cursor:' ',cursor:' opaque '}
      : {tracks:[{id:'13',name:'Last'}],has_more:'false',next_cursor:'not-used'};
  });
  const first=await plugin.search('pc',1,1,client);
  const second=await plugin.search('pc',2,1,client);
  const third=await plugin.search('pc',3,1,client);
  assert.deepEqual([first.items[0].title,second.items[0].title,third.items[0].title],['First','Second','Last']);
  assert.deepEqual(cursors,['0','0',' opaque ']); assert.equal(third.hasMore,false);
  await assert.rejects(plugin.search('pc',4,1,client),{code:'NOT_FOUND'});
});
test('guest PC search stops when a batch has no recognizable tracks', async()=>{
  const client=host(()=>({tracks:[{id:'invalid',name:'x'}],has_more:true,next_cursor:'unused'}));
  const result=await plugin.search('pc',1,5,client);
  assert.equal(result.items.length,0); assert.equal(result.hasMore,false);
  await assert.rejects(plugin.search('pc',2,5,client),{code:'NOT_FOUND'});
});

test('empty or invalid HTTP success bodies are reported as a failed request', async () => {
  for (const body of ['', '<html>', 'null', '[]']) {
    const mock = host(() => ({}));
    mock.http.request = async () => ({status: 200, body});
    await assert.rejects(plugin.search('test', 1, 5, mock), {code: 'NETWORK_REQUEST_FAILED'});
  }
});
