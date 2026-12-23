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

  // catalogRead is injected only for this invocation after the host selects an exact
  // reviewed operation. It is not a discovery API; a selected failure is terminal.
  const carReads = Object.freeze({search:'qishui.car.search.v1', lyrics:'qishui.car.lyrics.v1',
    isFavorite:'qishui.car.favorite-state.v1',accountSummary:'qishui.car.profile.v1',
    authenticationStatus:'qishui.car.auth-status.v1',userPlaylists:'qishui.car.playlists.v1',playlistDetail:'qishui.car.playlist-detail.v1'});
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  async function carRead(host, method, args) {
    if (typeof host.catalogRead !== 'function') fail('UNSUPPORTED_OPERATION');
    const reply = await host.catalogRead(carReads[method], args);
    if (!object(reply) || !Number.isInteger(reply.status)) fail('PLUGIN_ERROR');
    if (reply.status !== 200) {
      const errors = {401:'LOGIN_REQUIRED',403:'PERMISSION_DENIED',404:'NOT_FOUND',429:'RATE_LIMITED'};
      fail(errors[reply.status] || 'NETWORK_REQUEST_FAILED');
    }
    if (!object(reply.data)) fail('PLUGIN_ERROR');
    return reply.data;
  }
  async function request(host, origin, path, { query = {}, body, privateRead = false } = {}) {
    if (privateRead && (!host.account || origin !== pc || !['/luna/pc/me', '/luna/pc/me/playlist'].includes(path))) fail('LOGIN_REQUIRED');
    const parameters = Object.entries(query).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    const response = await host.http.request({
      ...(privateRead ? {credential: 'active'} : {}),
      url: origin + path + (parameters ? `?${parameters}` : ''),
      headers: { Accept: 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    if (response.status === 429) fail('RATE_LIMITED');
    if (response.status === 401 || response.status === 403) fail('LOGIN_REQUIRED');
    if (response.status === 404) fail('NOT_FOUND');
    if (response.status < 200 || response.status >= 300) fail('NETWORK_REQUEST_FAILED');
    let data;
    try { data = JSON.parse(response.body); } catch { fail('NETWORK_REQUEST_FAILED'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail('NETWORK_REQUEST_FAILED');
    if (Number(data.status_code ?? data.error_code ?? data.status_info?.status_code ?? 0) !== 0) fail('PLUGIN_ERROR');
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
      availability: (item.is_playable === false || (typeof item.is_playable === 'string' && item.is_playable.toLowerCase() === 'false')) ? 'unknown' : 'playable',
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

  function carQuality(keys) {
    const tiers = keys.map(key => key.toLowerCase());
    return [['hiResolution',['hires','hi_res']],['lossless',['lossless']],['high',['higher','highest','high']],['standard',['medium','standard']]]
      .find(([, aliases]) => aliases.some(alias => tiers.includes(alias)))?.[0];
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

  function carLyrics(raw) {
    if(typeof raw!=='string'||raw.length>24000) fail('INVALID_ARGUMENT');
    if(/\[\d{1,2}:\d{2}(\.\d{1,3})?\]/.test(raw)) return {lrc:raw};
    const output=[];
    const emit=(time,word)=>{
      const cs=Math.floor(time/10), pad=v=>String(v).padStart(2,'0');
      output.push(`[${pad(Math.floor(cs/6000))}:${pad(Math.floor(cs/100)%60)}.${pad(cs%100)}]${word}`);
    };
    for(const line of raw.split(/\r?\n/)) {
      const match=/\[(\d+),(\d+)\](.*)/.exec(line);
      if(!match) continue;
      const start=Number(match[1]);
      if(!Number.isSafeInteger(start)||start>86400000) continue;
      let text='', from=0, end=0;
      for(const word of match[3].matchAll(/<(\d+),(\d+),\d+>([^<]*)/g)) {
        const time=start+Number(word[1]), duration=Number(word[2]);
        if(!Number.isSafeInteger(time)||time>86400000||!Number.isSafeInteger(duration)||duration>600000) continue;
        if(text&&time-end>1200) {emit(from,text);text='';}
        if(!text) from=time;
        text+=word[3];end=time+duration;
      }
      if(text) emit(from,text);
    }
    const lrc=output.join('\n');
    if(lrc.length>24000) fail('INVALID_ARGUMENT');
    return {lrc};
  }

  function utf8Bytes(value) {
    let bytes = 0;
    for (const char of value) {
      const code = char.codePointAt(0);
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    }
    return bytes;
  }

  function homeRecommendations(resources, limit) {
    const first = new Map();
    for (const resource of resources) {
      const summary = playlist(resource);
      if (!summary || first.has(summary.id)) continue;
      const entity = resource.entity ?? resource;
      const item = entity.playlist ?? entity;
      const description = [item.description, item.intro].find(value => typeof value === 'string' && value.trim());
      // The published manifest does not authorize native recommendation artwork.
      first.set(summary.id, { summary, description });
    }
    const chosen = [...first.values()].slice(0, limit);
    const ordered = chosen.map(item => item.summary);
    let room = 128 * 1024 - utf8Bytes(JSON.stringify({ recommendedPlaylists: ordered, newSongs: [], rankings: [] }));
    for (const { summary, description } of chosen) {
      if (!description || room <= 0) continue;
      const bounded = Array.from(description).slice(0, 4096).join('');
      const width = ',"description":'.length + utf8Bytes(JSON.stringify(bounded));
      if (width <= room) {
        summary.description = bounded;
        room -= width;
      }
    }
    return ordered;
  }

  async function recommended(limit, host, project = resources => unique(resources.map(playlist))) {
    const data = await request(host, mobile, '/luna/discover/mix', { body: { count: Math.min(50, Math.max(1, limit)) } });
    return project(records(data.inner_block).flatMap(block => records(block.resources)), limit).slice(0, limit);
  }

  async function findPlaylists(query, page, pageSize, host) {
    const all = (await recommended(50, host)).filter(item => item.title.toLowerCase().includes(query.toLowerCase()));
    const offset = (page - 1) * pageSize;
    return { items: all.slice(offset, offset + pageSize), page, pageSize, total: all.length, hasMore: offset + pageSize < all.length };
  }

  // Read only the explicit projection; nothing from an unbound raw response is forwarded.
  const validated = value => { if (!value) fail('PLUGIN_ERROR'); };
  const exactId = id => typeof id === 'string' && Boolean(identity(id));
  const boundedText = (s,max) => typeof s==='string' && s.trim().length>0 && s.length<=max;
  const count = n => Number.isSafeInteger(n) && n>=0;
  function artwork(v) {
    validated(typeof v==='string' && /^https:\/\/p3\.douyinpic\.com\/[A-Za-z0-9/_~.%-]{1,1024}$/.test(v));
    return v;
  }
  function carPlaylist(v) {
    validated(object(v)&&exactId(v.id)&&boundedText(v.title,1024)&&v.isEditable===false);
    const out={id:v.id,title:v.title,isEditable:false};
    for(const [key,max] of [['creatorName',1024],['description',4096]]) if(v[key]!==undefined){
      validated(boundedText(v[key],max));out[key]=v[key];
    }
    if(v.trackCount!==undefined){validated(count(v.trackCount)&&v.trackCount<=2147483647);out.trackCount=v.trackCount;}
    if(v.artworkUrl!==undefined)out.artworkUrl=artwork(v.artworkUrl);
    return out;
  }
  function carTrack(v) {
    validated(object(v)&&exactId(v.id)&&boundedText(v.title,1024)&&Array.isArray(v.artists)&&v.artists.length>=1&&v.artists.length<=32&&
      ['unknown','playable','previewOnly','loginRequired','subscriptionRequired','regionRestricted','copyrightRestricted','unavailable'].includes(v.availability));
    const ref=(r,max)=>{validated(object(r)&&boundedText(r.name,max)&&(r.id===undefined||exactId(r.id)));
      return {name:r.name,...(r.id===undefined?{}:{id:r.id})};};
    const out={id:v.id,title:v.title,artists:v.artists.map(r=>ref(r,512)),availability:v.availability};
    if(v.album!==undefined){out.album=ref(v.album,1024);if(v.album.artworkUrl!==undefined)out.album.artworkUrl=artwork(v.album.artworkUrl);}
    if(v.artworkUrl!==undefined)out.artworkUrl=artwork(v.artworkUrl);
    if(v.durationMs!==undefined){validated(Number.isInteger(v.durationMs)&&v.durationMs>=1&&v.durationMs<=86400000);out.durationMs=v.durationMs;}
    if(v.bestQuality!==undefined){validated(['standard','high','lossless','hiResolution','immersive','master'].includes(v.bestQuality));out.bestQuality=v.bestQuality;}
    return out;
  }
  async function boundCollection(host,method,args) {
    if (host.catalogRead===undefined) return carLibrary(host);
    if (host.account?.id!=='qishui-car') fail('LOGIN_REQUIRED');
    const paged=method==='userPlaylists'||method==='playlistDetail';
    if (paged && (![args.page,args.pageSize].every(n=>Number.isInteger(n)&&n>=1&&n<=100)||
      (method==='playlistDetail'&&!exactId(args.id)))) fail('INVALID_ARGUMENT');
    const data=await carRead(host,method,args);
    if(!paged){
      validated(typeof data.id==='string'&&/^[a-f0-9]{64}$/.test(data.id)&&boundedText(data.displayName,512));
      const account={id:data.id,displayName:data.displayName,subtitle:'汽水音乐车机'};
      return method==='accountSummary'?account:{type:'signedIn',account};
    }
    const pageOf=(v,project)=>{
      validated(object(v)&&v.page===args.page&&v.pageSize===args.pageSize&&Array.isArray(v.items)&&
        v.items.length<=args.pageSize&&typeof v.hasMore==='boolean'&&(v.total===undefined||count(v.total)));
      return {page:v.page,pageSize:v.pageSize,items:v.items.map(project),hasMore:v.hasMore,...(v.total===undefined?{}:{total:v.total})};
    };
    if(method==='userPlaylists')return pageOf(data,carPlaylist);
    const summary=carPlaylist(data.summary);
    if(summary.id!==args.id)fail('CONFLICT');
    return {summary,tracks:pageOf(data.tracks,carTrack)};
  }

  function carLibrary(host) {
    if (!host.nativeCatalog?.library) fail('UNSUPPORTED_OPERATION');
    return host.nativeCatalog.library();
  }

  async function accountSummary(host) {
    if (host.catalogRead!==undefined || host.account?.id === 'qishui-car') return boundCollection(host,'accountSummary',{});
    if (!host.account) return null;
    const data = await request(host, pc, '/luna/pc/me', {query: {aid: '386088'}, privateRead: true});
    const profile = data.my_info ?? data.user ?? data;
    const id = identity(profile.id);
    if (!id) fail('LOGIN_REQUIRED');
    return {id, displayName: text(profile.nickname).slice(0, 120) || '汽水音乐用户',
      subtitle: profile.is_vip === true ? '汽水音乐 VIP' : '汽水音乐'};
  }

  const qrTitle='汽水音乐 PC 扫码登录',qrCookie='sessionid',qrHeaders={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'};
  const qrUrl=/^https:\/\/(?:[a-z0-9-]+\.)*(?:qishui|douyin)\.com\/[^\s\\]*[?&]token=[^\s\\]+$/i;
  const qrParams='passport_jssdk_version=2.4.13&passport_jssdk_type=normal&is_from_ttaccountsdk=1&aid=386088';
  const qrForm='need_logo=false&need_short_url=false&is_new_login=1&next=https%3A%2F%2Fapi.qishui.com';
  async function qrStart(host) {
    const iid='27960026095955';
    const root=await qrRequest(host,pc+'/passport/web/get_qrcode/?'+qrParams+'&iid='+iid+'&'+qrForm);
    const data=root.data??root;
    return {iid,key:data.token,url:data.qrcode_index_url};
  }
  async function qrPoll(host,state) {
    const root=await qrRequest(host,pc+'/passport/web/check_qrconnect/?'+qrParams+'&iid='+encodeURIComponent(state.iid),
      qrForm+'&is_frontier=true&token='+encodeURIComponent(state.key));
    const data=root.data??root;
    const code=Number(data.error_code??root.error_code??0);
    if(code===2046) return 'blocked';
    if(code===2) return 'expired';
    if(await host.auth.loginReady()) return 'confirmed';
    if(root.rateLimited||code===7) return 'limited';
    if(code!==0) return 'error';
    const status=String(data.status??'').toLowerCase();
    if(['expired','expire','timeout','cancelled','canceled','refused'].includes(status)) return 'expired';
    if(['3','confirmed','success'].includes(status)||data.logged_in===true) {
      if(!/^https:\/\/api\.qishui\.com\/[^\s\\]+$/.test(data.redirect_url)) return 'error';
      await host.http.request({url:data.redirect_url,jar:'login',headers:qrHeaders});
      return await host.auth.loginReady()?'confirmed':'error';
    }
    return ['2','scanned','scaned'].includes(status)?'scanned':'waiting';
  }
  // The challenge dies with the runtime. Only a user click can start or commit a login.
  async function qrState(host) {
    if (!host.auth?.pendingLogin) return null;
    const state=JSON.parse(await host.auth.pendingLogin() || 'null');
    return state && state.until>Date.now() && state.until<=Date.now()+300000 ? state : null;
  }
  async function qrPage(host) {
    const state=await qrState(host);
    const controls=[];
    const page={template:'connection',title:qrTitle,controls};
    if(!host.auth?.pendingLogin) {
      controls.push({type:'status',id:'upgrade',label:'扫码登录',value:'请更新宿主后再使用扫码登录'});
    } else if(!state) {
      controls.push({type:'button',id:'begin',label:host.account?'扫码添加另一个账号':'生成登录二维码'});
    } else {
      if(state.confirmed) controls.push({type:'button',id:'confirm',label:'保存并切换至已确认的插件账号'});
      else {
        controls.push({type:'qr',id:'scan',label:state.scanned?'请在手机上确认':'请使用官方客户端扫码',value:state.url});
        page.pollIntervalMs=3000;page.pollControl='poll';
      }
      controls.push({type:'button',id:'cancel',label:'取消本次登录'});
    }
    return page;
  }
  async function qrAction(control,host) {
    const auth=host.auth;
    if(!auth?.pendingLogin || !auth.loginReady) fail('UNSUPPORTED_OPERATION');
    if(control==='cancel') {await auth.clearJar();return {refresh:true};}
    if(control==='begin') {
      await auth.clearJar();
      const data=await qrStart(host);
      if(typeof data.key!=='string'||!data.key||data.key.length>1024||typeof data.url!=='string'||data.url.length>512||!qrUrl.test(data.url)) fail('PLUGIN_ERROR');
      await auth.setPendingLogin(JSON.stringify({...data,until:Date.now()+180000}));
      return {refresh:true};
    }
    const state=await qrState(host);
    if(!state) {await auth.clearJar();return {message:'二维码已过期',refresh:true};}
    if(control==='confirm' && state.confirmed && await auth.loginReady()) {
      await auth.commitSession({displayName:qrTitle,jarFields:{token:qrCookie}});
      return {message:'已添加插件账号',refresh:true};
    }
    if(control!=='poll'||state.confirmed) fail('INVALID_ARGUMENT');
    let result;
    try {result=await qrPoll(host,state);} catch (_) {result='error';}
    if(result==='waiting') return {refresh:false};
    if(result==='scanned'||result==='confirmed' && await auth.loginReady()) {
      if(result==='scanned'&&state.scanned) return {refresh:false};
      await auth.setPendingLogin(JSON.stringify({...state,scanned:true,confirmed:result==='confirmed'}));
      return {refresh:true};
    }
    await auth.clearJar();
    return {message:({expired:'二维码已过期',blocked:'请在官方客户端完成验证',limited:'请求受限，请稍后再试'})[result]||'登录未确认，请重新扫码',refresh:true};
  }
  async function qrRequest(host,url,body) {
    const result=await host.http.request({url,jar:'login',headers:{Accept:'application/json',...qrHeaders,
      ...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{})},...(body?{method:'POST',body}:{})});
    if(result.status===429) return {rateLimited:true};
    if(result.status!==200) fail('NETWORK_REQUEST_FAILED');
    return JSON.parse(result.body);
  }
  globalThis.meloxPlugin = {
    async mediaOrder(requested,options) {
      if(!Array.isArray(options)||!options.length||options.length>128) throw {code:'INVALID_ARGUMENT'};
      const rank = t => ['standard','high','lossless','hiResolution','immersive','master'].indexOf(t);
      const preference = row => rank(row.tier)<=rank(requested)?rank(row.tier):-rank(row.tier)-1;
      const compare = (a,b) => a.priority-b.priority || preference(b)-preference(a) || b.bitrate-a.bitrate;
      return {keys:options.slice().sort(compare).map(o=>o.key)};
    },
    async uiPage(req,host) {
      if(req.entry==='login') return {template:'connection',title:'汽水音乐车机登录',controls:[
        {id:'car',type:'nativeSignIn',label:'使用汽水音乐扫码',value:'qishuiCar'},
      ]};
      if(req.entry==='pc-login') return qrPage(host);
      fail('INVALID_ARGUMENT');
    },
    async uiAction(req,host) {if(req.entry!=='pc-login') fail('INVALID_ARGUMENT');return qrAction(req.control,host);},
    async sessionTracks(rows) {
      const items=rows.map(row=>{
        const t=row.track_entity??row.entity??row,base=t.base_info??t;
        const value=track({id:base.id??t.id,name:base.name??t.name,duration_ms:base.duration_ms??t.duration_ms,
          artists:t.related_info?.artist_links,album:t.related_info?.album_link});
        if(!value) fail('PLUGIN_ERROR');
        const quality=carQuality(Object.keys(t.commerce_info?.quality_map??{}));
        return {...value,...(quality?{bestQuality:quality}:{})};
      });
      return {items};
    },
    async sessionPlaylists(rows) {
      return {items:rows.map(row=>{
        const p=row.playlist??row,b=p.base_info??p;
        const item=playlist({id:b.id??p.id,title:b.title??b.name,count_tracks:p.resource_cnt?.track_cnt??p.count_tracks});
        if(!item) fail('PLUGIN_ERROR');
        const description=text(b.desc??p.description).slice(0,4096);
        return {...item,isEditable:false,...(description?{description}:{}),
          ...(Number.isInteger(b.type)&&b.type>=0?{collectionType:b.type}:{})};
      })};
    },
    async sessionLyrics(raw) { return carLyrics(raw); },
    async sessionFavorite(id,favorite) {
      if(!identity(id)||typeof favorite!=='boolean') fail('INVALID_ARGUMENT');
      const payload={media:[{id,type:'track'}],...(favorite?{scene:'',collect_action:1}:{})};
      return {id,favorite,operation:favorite?'collect':'cancelCollect',payload:JSON.stringify(payload)};
    },
    async isFavorite(track, host) {
      if (host.account?.id !== 'qishui-car') fail('LOGIN_REQUIRED');
      if (typeof track?.id !== 'string' || !identity(track.id)) fail('INVALID_ARGUMENT');
      if (host.catalogRead !== undefined) {
        const data=await carRead(host,'isFavorite',{id:track.id});
        if (typeof data.favorite!=='boolean') fail('PLUGIN_ERROR');
        return data.favorite;
      }
      return carLibrary(host);
    },
    async setFavorite(track, favorite, host) {
      if (host.account?.id !== 'qishui-car') fail('LOGIN_REQUIRED');
      if (typeof track?.id !== 'string' || !identity(track.id) || typeof favorite !== 'boolean') fail('INVALID_ARGUMENT');
      // This capability is separate from catalogRead. The host owns a single-use
      // invocation ticket bound to the original method, target, action and session.
      const mutate=host.catalogMutate;
      if (mutate!==undefined) {
        if (typeof mutate!=='function') fail('UNSUPPORTED_OPERATION');
        const id=track.id;
        const reply=await mutate('qishui.car.favorite-write.v1',{id,favorite});
        if (!object(reply)||!Number.isInteger(reply.status)) fail('PLUGIN_ERROR');
        if (reply.status!==200) {
          const errors={401:'LOGIN_REQUIRED',403:'PERMISSION_DENIED',409:'CONFLICT',429:'RATE_LIMITED'};
          fail(errors[reply.status]||'NETWORK_REQUEST_FAILED');
        }
        const ack=reply.data;
        if (!object(ack)||ack.id!==id||ack.favorite!==favorite||ack.committed!==true) fail('CONFLICT');
        return;
      }
      if (!host.nativeCatalog?.favorite) fail('UNSUPPORTED_OPERATION');
      await host.nativeCatalog.favorite({id: track.id, favorite});
    },
    accountSummary,
    async authenticationStatus(host) {
      if (host.catalogRead!==undefined || host.account?.id === 'qishui-car') return boundCollection(host,'authenticationStatus',{});
      if (!host.account) return {type: 'signedOut'};
      try { return {type: 'signedIn', account: await accountSummary(host)}; }
      catch (error) {
        if (error?.code === 'LOGIN_REQUIRED') return {type: 'expired', accountId: host.account.id};
        throw error;
      }
    },
    async userPlaylists(page, pageSize, host) {
      if (host.catalogRead!==undefined || host.account?.id === 'qishui-car') return boundCollection(host,'userPlaylists',{page,pageSize});
      if (!host.account) fail('LOGIN_REQUIRED');
      const data = await request(host, pc, '/luna/pc/me/playlist', {
        query: {aid: '386088', iid: '27960026095955', version_code: '30020100'}, privateRead: true,
      });
      if (!Array.isArray(data.playlists)) fail('NETWORK_REQUEST_FAILED');
      const all = unique(records(data.playlists).map(playlist));
      const start = (page - 1) * pageSize;
      return {items: all.slice(start, start + pageSize), page, pageSize, total: all.length, hasMore: start + pageSize < all.length};
    },
    async savedAlbums() { fail('UNSUPPORTED_OPERATION'); },
    async followedArtists() { fail('UNSUPPORTED_OPERATION'); },
    async resolveDownload(item, quality, host) {
      if (item?.availability === 'previewOnly' || item?.availability === 'unavailable') return { type: 'unavailable' };
      const result = await globalThis.meloxPlugin.resolvePlayback(item, quality, host);
      if (result.type === 'preview') return { type: 'unavailable', reason: '试听片段不能作为完整曲目保存' };
      return result;
    },
    async search(query, page, pageSize, host) {
      if (typeof query !== 'string') fail('INVALID_ARGUMENT');
      if (!query.trim()) return { items: [], page, pageSize, hasMore: false };
      if (host.catalogRead !== undefined || host.nativeCatalog?.qishuiSearch) {
        const scoped = host.catalogRead !== undefined;
        if (scoped && (typeof query!=='string' || query.length>1024 || !Number.isInteger(page) ||
            page<1 || page>500 || !Number.isInteger(pageSize) || pageSize<1 || pageSize>100)) fail('INVALID_ARGUMENT');
        const result = scoped ? await carRead(host,'search',{query:query.trim(),page,pageSize}) : await host.nativeCatalog.qishuiSearch();
        if (!Array.isArray(result?.rows) || typeof result.hasMore !== 'boolean' || result.rows.length > pageSize) fail('PLUGIN_ERROR');
        const items = result.rows.map(row => {
          if (scoped && (!object(row) || typeof row.id!=='string' || !identity(row.id) ||
              typeof row.name!=='string' || !row.name.trim() || row.name.length>1024 ||
              !Array.isArray(row.qualityKeys) || row.qualityKeys.length>9 ||
              row.qualityKeys.some(k=>typeof k!=='string'||!['hires','hi_res','lossless','higher','highest','high','medium','standard'].includes(k)) ||
              (row.artworkUrl!==undefined && (typeof row.artworkUrl!=='string' ||
                !/^https:\/\/p3\.douyinpic\.com\/aweme\/(?:720x720|1080x1080)\/[A-Za-z0-9/_~.%-]{1,512}$/.test(row.artworkUrl))))) fail('PLUGIN_ERROR');
          if (scoped) {
            const reference=(v,max)=>object(v)&&typeof v.name==='string'&&v.name.trim()&&v.name.length<=max&&
              (v.id===undefined||(typeof v.id==='string'&&identity(v.id)));
            if (!Array.isArray(row.artists)||row.artists.length>16||row.artists.some(a=>!reference(a,512))||
                (row.album!==undefined&&!reference(row.album,1024))||
                (row.duration_ms!==undefined&&(!Number.isInteger(row.duration_ms)||row.duration_ms<1||row.duration_ms>86400000))) fail('PLUGIN_ERROR');
          }
          // Never let an unexpected provider wrapper replace the vetted ID/title.
          const value = track(scoped ? {id:row.id,name:row.name,artists:row.artists,album:row.album,duration_ms:row.duration_ms} : row);
          if (!value || typeof row.id !== 'string' || !Array.isArray(row.qualityKeys)) fail('PLUGIN_ERROR');
          const bestQuality = carQuality(row.qualityKeys);
          const artworkUrl = row.artworkUrl;
          return {...value, ...(bestQuality ? {bestQuality} : {}), ...(artworkUrl ? {artworkUrl} : {})};
        });
        return {items, page, pageSize, hasMore: result.hasMore};
      }
      return pageFor(host, { kind: 'search', identity: JSON.stringify([query.trim(), pageSize]) }, page, pageSize, '0', async cursor => {
        const data = await request(host, pc, '/luna/pc/search/track', {
          query: { aid: '386088', app_name: 'luna_pc', version_name: '3.0.0', version_code: '30000000', device_platform: 'windows', q: query.trim(), cursor, search_method: 'input' },
        });
        const grouped = records(data.result_groups).flatMap(group => records(group.data));
        // Qishui's PC search supplies an entire batch, not one client-sized page.
        // Keep the first metadata row for an ID, as the native distinctBy does.
        const seen = new Set(), items = [];
        for (const row of grouped.length ? grouped : records(data.tracks)) {
          const item = track(row);
          if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); }
        }
        const cursorText = value => typeof value === 'string' ? value :
          Number.isSafeInteger(value) ? String(value) : '';
        const primary = cursorText(data.next_cursor);
        const next = primary.trim() ? primary : cursorText(data.cursor);
        const more = data.has_more === true ||
          (typeof data.has_more === 'string' && data.has_more.toLowerCase() === 'true');
        return { items, next: items.length && more && next.trim() ? next : '' };
      });
    },
    async homeFeed(playlistLimit, _newSongLimit, _rankingLimit, host) {
      return { recommendedPlaylists: await recommended(playlistLimit, host, homeRecommendations), newSongs: [], rankings: [] };
    },
    playlists: (page, pageSize, host) => findPlaylists('', page, pageSize, host),
    searchPlaylists: findPlaylists,
    async playlistDetail(id, page, pageSize, host) {
      if (host.catalogRead!==undefined || host.account?.id === 'qishui-car') return boundCollection(host,'playlistDetail',{id,page,pageSize});
      if (!identity(id)) fail('INVALID_ARGUMENT');
      let summary = { id, title: '汽水音乐歌单' };
      const tracks = await pageFor(host, { kind: 'playlist', identity: JSON.stringify([id, pageSize]) }, page, pageSize, '', async cursor => {
        const data = await request(host, mobile, '/luna/playlist/detail', { body: { playlist_id: id, count: pageSize, ...(cursor ? { cursor } : {}) } });
        const resolved = data.playlist && playlist(data.playlist);
        if (resolved?.id === id) summary = resolved;
        return { items: records(data.media_resources).map(track).filter(Boolean), next: data.has_more === false ? '' : String(data.next_cursor ?? '') };
      });
      return { summary, tracks };
    },
    async lyrics(item, host) {
      const id = identity(item.id);
      if (!id) return { lines: [] };
      if (host.catalogRead !== undefined) {
        const data=await carRead(host,'lyrics',{id});
        if (typeof data.content!=='string' || data.content.length>24000) fail('PLUGIN_ERROR');
        return lyrics({lyric:{content:carLyrics(data.content).lrc}});
      }
      if (host.nativeCatalog?.qishuiLyrics) {
        let raw;
        try { raw = await host.nativeCatalog.qishuiLyrics(); }
        catch (error) { if (error?.code !== 'NETWORK_REQUEST_FAILED') throw error; }
        if (raw) {
          const parsed = lyrics({lyric:{content:carLyrics(raw).lrc}});
          if (parsed.lines.length) return parsed;
        }
      }
      return lyrics(await seo(host, id));
    },
    async resolvePlayback(item, quality, host) {
      const id = identity(item.id);
      if (!id || item.availability === 'unavailable') return { type: 'unavailable' };
      if(host.account?.id==='qishui-car') return item.availability==='previewOnly'?{type:'unavailable'}:{type:'nativeAccountMedia',id};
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
      const selected = quality === 'standard' ? candidates[0] : quality === 'high'
        ? candidates.filter(candidate => candidate.bitrate > 0 && candidate.bitrate <= 320000).pop() ?? candidates[0]
        : candidates[candidates.length - 1];
      if (!selected) return { type: 'unavailable' };
      const durationMs = Math.round(Number(model.video_duration) * 1000);
      const full = Number(data.seo_track?.track?.duration ?? item.durationMs);
      if (item.availability === 'previewOnly' || player.is_preview === true || player.is_preview === 1 || (durationMs > 0 && durationMs + 2000 < full)) {
        return { type: 'preview', url: selected.url, ...(durationMs > 0 && durationMs <= 86400000 ? { durationMs } : {}) };
      }
      const bitrate = Number.isSafeInteger(selected.bitrate) && selected.bitrate > 0 && selected.bitrate <= 2147483647
        ? selected.bitrate : undefined;
      const expiry = Number(player.expire_at ?? model.url_expire);
      const expiresAtEpochMs = expiry < 10000000000 ? expiry * 1000 : expiry;
      return {
        type: 'playable', url: selected.url, format: selected.format,
        actualQuality: selected.format === 'flac' ? 'lossless' : (bitrate ?? 0) >= 256000 ? 'high' : 'standard',
        ...(bitrate ? { bitrate } : {}),
        ...(Number.isSafeInteger(expiresAtEpochMs) && expiresAtEpochMs > 0 ? { expiresAtEpochMs } : {}),
      };
    },
  };
})();
