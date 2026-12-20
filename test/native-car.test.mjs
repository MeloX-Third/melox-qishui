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
