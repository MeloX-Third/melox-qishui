import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'), context);
const plugin = context.meloxPlugin;

const id = '9223372036854775807';
const payload = { inner_block: [
  { resources: [
    { entity: { playlist: { id, title: ' ', intro: 'invalid' } } },
    { entity: { track: { id: '301', name: 'Not a playlist' } } },
    { entity: { playlist: { id, title: 'First', description: '\t', intro: 'original note', count_tracks: 0,
      url_cover: 'https://p3.douyinpic.com/aweme/720x720/fixture.jpeg' } } },
    { entity: { playlist: { id: '205', name: 'Second', description: 'preferred', intro: 'other' } } },
  ] },
  { resources: [{ entity: { playlist: { id, title: 'Later', count_tracks: 9 } } }, { id: '206', title: 'Third' }] },
] };
const plain = value => JSON.parse(JSON.stringify(value));
const mock = (input, calls) => ({ http: { async request(request) {
  assert.equal(new URL(request.url).pathname, '/luna/discover/mix');
  assert.equal(request.method, 'POST');
  assert.equal(request.credential, undefined);
  calls.push(JSON.parse(request.body));
  return { status: 200, body: JSON.stringify(input) };
} } });

test('home keeps the first valid entry in order and safe description without gaining artwork', async () => {
  const calls = [];
  const home = plain(await plugin.homeFeed(2, 10, 10, mock(payload, calls)));
  assert.deepEqual(calls, [{ count: 2 }]);
  assert.deepEqual(home, {
    recommendedPlaylists: [
      { id, title: 'First', trackCount: 0, description: 'original note' },
      { id: '205', title: 'Second', description: 'preferred' },
    ],
    newSongs: [],
    rankings: [],
  });
});

test('home bounds a provided description and does not invent one for an absent description', async () => {
  const calls = [];
  const items = plain(await plugin.homeFeed(2, 0, 0, mock({ inner_block: [{ resources: [
    { id, name: 'First', description: '测'.repeat(4100) },
    { id: '205', name: 'Second', description: ' ' },
  ] }] }, calls))).recommendedPlaylists;
  assert.equal(items[0].description.length, 4096);
  assert.equal(Object.hasOwn(items[1], 'description'), false);
  assert.deepEqual(calls, [{ count: 2 }]);
});

test('optional home descriptions never exceed the host JSON budget or remove list positions', async () => {
  const calls = [];
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: String(i + 1), title: '长'.repeat(500) + i,
    description: '💿'.repeat(3_000) + '\"'.repeat(1_000),
  }));
  const home = plain(await plugin.homeFeed(50, 0, 0, mock({ inner_block: [{ resources: rows }] }, calls)));
  assert.deepEqual(calls, [{ count: 50 }]);
  assert.deepEqual(home.recommendedPlaylists.map(item => item.id), rows.map(item => item.id));
  const withDescription = home.recommendedPlaylists.filter(item => typeof item.description === 'string');
  assert.ok(withDescription.length > 0 && withDescription.length < rows.length);
  assert.ok(Buffer.byteLength(JSON.stringify(home), 'utf8') <= 128 * 1024);
});

test('standard playlist listing and search keep their previous last-entry mapping and shape', async () => {
  const calls = [];
  const host = mock(payload, calls);
  assert.deepEqual(plain(await plugin.playlists(1, 2, host)), {
    items: [{ id, title: 'Later', trackCount: 9 }, { id: '205', title: 'Second' }],
    page: 1, pageSize: 2, total: 3, hasMore: true,
  });
  assert.deepEqual(plain(await plugin.searchPlaylists('later', 1, 2, host)), {
    items: [{ id, title: 'Later', trackCount: 9 }],
    page: 1, pageSize: 2, total: 1, hasMore: false,
  });
  assert.deepEqual(calls, [{ count: 50 }, { count: 50 }]);
});
