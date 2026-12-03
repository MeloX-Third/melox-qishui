/* SPDX-License-Identifier: GPL-3.0-only */
(() => {
  const pc = 'https://api.qishui.com';
  const mobile = 'https://beta-luna.douyin.com';
  const records = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
  const text = value => typeof value === 'string' ? value.trim() : '';
  const identity = value => {
    const id = typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
    return /^[1-9][0-9]{0,31}$/.test(id) ? id : '';
  };
  const fail = code => { throw { code }; };

  async function request(host, origin, path, { query = {}, body } = {}) {
    const parameters = Object.entries(query).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    const response = await host.http.request({
      url: origin + path + (parameters ? `?${parameters}` : ''),
      headers: { Accept: 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    if (response.status === 429) fail('RATE_LIMITED');
    if (response.status === 401 || response.status === 403) fail('LOGIN_REQUIRED');
    if (response.status === 404) fail('NOT_FOUND');
    if (response.status < 200 || response.status >= 300) fail('NETWORK_REQUEST_FAILED');
    const data = JSON.parse(response.body);
    if (!data || Number(data.status_code ?? data.error_code ?? data.status_info?.status_code ?? 0) !== 0) fail('PLUGIN_ERROR');
    return data;
  }

  function track(resource) {
    const entity = resource.entity ?? resource;
    const item = entity.track_wrapper?.track ?? entity.track ?? entity;
    const id = identity(item.id);
    const title = text(item.name) || text(item.trackName);
    if (!id || !title) return null;
    const artists = records(item.artists).flatMap(artist => {
      const name = text(artist.name) || text(artist.simple_display_name) || text(artist.user_info?.nickname);
      const id = identity(artist.id);
      return name ? [{ name: name.slice(0, 512), ...(id ? { id } : {}) }] : [];
    });
    const album = text(item.album?.name);
    const albumId = identity(item.album?.id);
    const duration = Number(item.duration ?? item.duration_ms);
    const rawBitrate = Math.max(0, ...['bit_rate', 'bitrate', 'max_bitrate', 'br'].map(key => Number(item[key])).filter(Number.isSafeInteger));
    const bitrate = rawBitrate < 10000 ? rawBitrate * 1000 : rawBitrate;
    const bestQuality = bitrate >= 900000 ? 'lossless' : bitrate >= 256000 ? 'high' : 'standard';
    return {
      id, title: title.slice(0, 1024),
      artists: artists.length ? artists.slice(0, 32) : [{ name: '未知歌手' }],
      ...(album ? { album: { name: album.slice(0, 1024), ...(albumId ? { id: albumId } : {}) } } : {}),
      availability: item.is_playable === false ? 'unknown' : 'playable',
      ...(bitrate > 0 && bitrate <= 2147483647 ? { bestBitrate: bitrate, bestQuality } : {}),
      ...(Number.isInteger(duration) && duration > 0 && duration <= 86400000 ? { durationMs: duration } : {}),
    };
  }

  function playlist(resource) {
    const entity = resource.entity ?? resource;
    const item = entity.playlist ?? entity;
    const id = identity(item.id);
    const title = text(item.title) || text(item.name);
    const count = Number(item.count_tracks ?? item.track_count);
    if (!id || !title) return null;
    return { id, title: title.slice(0, 1024), ...(Number.isInteger(count) && count >= 0 && count <= 2147483647 ? { trackCount: count } : {}) };
  }

  const unique = list => [...new Map(list.filter(Boolean).map(item => [item.id, item])).values()];
  async function pageFor(host, key, page, pageSize, initialCursor, fetchPage) {
    const storageKey = `${key.kind}-cursors`;
    let states;
    try { states = JSON.parse(await host.storage.get(storageKey) ?? '[]'); } catch (_) { states = []; }
    if (!Array.isArray(states)) states = [];
    const previous = states.find(state => state?.identity === key.identity);
    const state = page === 1
      ? { identity: key.identity, pages: { 1: { cursor: initialCursor, offset: 0 } } }
      : previous;
    const entry = state?.pages?.[page];
    if (!entry) fail('NOT_FOUND');
    const result = await fetchPage(entry.cursor);
    const items = result.items.slice(entry.offset, entry.offset + pageSize);
    const remaining = entry.offset + pageSize < result.items.length;
    const hasMore = remaining || Boolean(result.next && result.next !== entry.cursor);
    if (hasMore) {
      state.pages[page + 1] = remaining
        ? { cursor: entry.cursor, offset: entry.offset + pageSize }
        : { cursor: result.next, offset: 0 };
    } else delete state.pages[page + 1];
    for (const position of Object.keys(state.pages)) if (Number(position) < page - 10) delete state.pages[position];
    states = [state, ...states.filter(other => other?.identity !== key.identity).slice(0, 2)];
    // Bound each storage value to less than 16 KiB even for multibyte cursors.
    while (states.length > 1 && JSON.stringify(states).length > 5000) states.pop();
    for (const position of Object.keys(state.pages)) {
      if (JSON.stringify(states).length <= 5000) break;
      if (Number(position) !== page + 1) delete state.pages[position];
    }
    const stored = JSON.stringify(states);
    if (stored.length > 5000) fail('UNSUPPORTED_OPERATION');
    await host.storage.set(storageKey, stored);
    return { items, page, pageSize, hasMore };
  }

  const seo = (host, id) => request(host, mobile, '/luna/h5/seo_track', { query: { track_id: id, device_platform: 'web' } });

  function lyrics(data) {
    const lines = [];
    const rows = text(data.lyric?.content).split(/\r?\n/);
    for (const row of rows) {
      const stamps = [...row.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
      if (!stamps.length) continue;
      const last = stamps[stamps.length - 1];
      const words = row.slice(last.index + last[0].length).trim();
      if (!words) continue;
      for (const stamp of stamps) {
        const timeMs = Math.trunc((Number(stamp[1]) * 60 + Number(stamp[2].replace(':', '.'))) * 1000);
        if (timeMs <= 86400000) lines.push({ timeMs, text: words.slice(0, 4096) });
      }
    }
    if (lines.length) {
      lines.sort((left, right) => left.timeMs - right.timeMs);
      return { lines: lines.slice(0, 2000).map((line, index) => ({
        ...line,
        durationMs: lines[index + 1] ? Math.max(100, lines[index + 1].timeMs - line.timeMs)
          : Math.min(8000, Math.max(2000, line.text.length * 320)),
      })) };
    }
    return {
      lines: rows.map(row => row.trim()).filter(row => row && !row.startsWith('[') && !row.startsWith('<'))
        .slice(0, 2000).map(row => ({ timeMs: 0, text: row.slice(0, 4096) })),
      isUnsynchronized: true,
    };
  }

  async function recommended(limit, host) {
    const data = await request(host, mobile, '/luna/discover/mix', { body: { count: Math.min(50, Math.max(1, limit)) } });
    return unique(records(data.inner_block).flatMap(block => records(block.resources)).map(playlist)).slice(0, limit);
  }

  async function findPlaylists(query, page, pageSize, host) {
    const all = (await recommended(50, host)).filter(item => item.title.toLowerCase().includes(query.toLowerCase()));
    const offset = (page - 1) * pageSize;
    return { items: all.slice(offset, offset + pageSize), page, pageSize, total: all.length, hasMore: offset + pageSize < all.length };
  }

  globalThis.meloxPlugin = {
    async search(query, page, pageSize, host) {
      if (!query.trim()) return { items: [], page, pageSize, hasMore: false };
      return pageFor(host, { kind: 'search', identity: JSON.stringify([query.trim(), pageSize]) }, page, pageSize, '0', async cursor => {
        const data = await request(host, pc, '/luna/pc/search/track', {
          query: { aid: '386088', app_name: 'luna_pc', version_name: '3.0.0', version_code: '30000000', device_platform: 'windows', q: query.trim(), cursor, search_method: 'input' },
        });
        const grouped = records(data.result_groups).flatMap(group => records(group.data));
        return { items: unique((grouped.length ? grouped : records(data.tracks)).map(track)), next: data.has_more ? String(data.next_cursor ?? data.cursor ?? '') : '' };
      });
    },
    async homeFeed(playlistLimit, _newSongLimit, _rankingLimit, host) {
      return { recommendedPlaylists: await recommended(playlistLimit, host), newSongs: [], rankings: [] };
    },
    playlists: (page, pageSize, host) => findPlaylists('', page, pageSize, host),
    searchPlaylists: findPlaylists,
    async playlistDetail(id, page, pageSize, host) {
      if (!identity(id)) fail('INVALID_ARGUMENT');
      let summary = { id, title: '汽水音乐歌单' };
      const tracks = await pageFor(host, { kind: 'playlist', identity: JSON.stringify([id, pageSize]) }, page, pageSize, '', async cursor => {
        const data = await request(host, mobile, '/luna/playlist/detail', { body: { playlist_id: id, count: pageSize, ...(cursor ? { cursor } : {}) } });
        const resolved = data.playlist && playlist(data.playlist);
        if (resolved?.id === id) summary = resolved;
        return { items: unique(records(data.media_resources).map(track)), next: data.has_more === false ? '' : String(data.next_cursor ?? '') };
      });
      return { summary, tracks };
    },
    async lyrics(item, host) {
      const id = identity(item.id);
      return id ? lyrics(await seo(host, id)) : { lines: [] };
    },
    async resolvePlayback(item, quality, host) {
      const id = identity(item.id);
      if (!id || item.availability === 'unavailable') return { type: 'unavailable' };
      const data = await seo(host, id);
      const player = data.track_player;
      if (!player || player.spade_a) return { type: 'unavailable' };
      let model;
      try { model = typeof player.video_model === 'string' ? JSON.parse(player.video_model) : player.video_model; }
      catch (_) { return { type: 'unavailable' }; }
      if (!model || model.spade_a) return { type: 'unavailable' };
      const variants = records(Object.values(model.video_list ?? {}));
      const candidates = [];
      for (const variant of variants) {
        if (variant.spade_a) continue;
        const url = [variant.main_url, variant.backup_url].find(value => typeof value === 'string' && value.length <= 4096 && /^https:\/\/audio\.douyinvod\.com\/[^\s\\#]+$/.test(value));
        const format = text(variant.video_meta?.vtype).toLowerCase();
        if (url && ['m4a', 'mp3', 'aac', 'flac', 'ogg', 'opus', 'wav'].includes(format)) candidates.push({ url, format, bitrate: Number(variant.video_meta?.bitrate ?? 0) });
      }
      candidates.sort((left, right) => left.bitrate - right.bitrate);
      const selected = quality === 'standard' ? candidates[0] : candidates[candidates.length - 1];
      if (!selected) return { type: 'unavailable' };
      const durationMs = Math.round(Number(model.video_duration) * 1000);
      const full = Number(data.seo_track?.track?.duration ?? item.durationMs);
      if (player.is_preview === true || (durationMs > 0 && durationMs + 2000 < full)) {
        return { type: 'preview', url: selected.url, ...(durationMs > 0 && durationMs <= 86400000 ? { durationMs } : {}) };
      }
      const bitrate = Number.isSafeInteger(selected.bitrate) && selected.bitrate > 0 && selected.bitrate <= 2147483647
        ? selected.bitrate : undefined;
      const expiry = Number(player.expire_at ?? model.url_expire);
      const expiresAtEpochMs = expiry < 10000000000 ? expiry * 1000 : expiry;
      return {
        type: 'playable', url: selected.url, format: selected.format,
        actualQuality: (bitrate ?? 0) >= 256000 ? 'high' : 'standard',
        ...(bitrate ? { bitrate } : {}),
        ...(Number.isSafeInteger(expiresAtEpochMs) && expiresAtEpochMs > 0 ? { expiresAtEpochMs } : {}),
      };
    },
  };
})();
