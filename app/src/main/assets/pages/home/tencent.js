(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var CHANNELS = [
        { id: '100113', label: '电视剧' },
        { id: '100173', label: '电影' },
        { id: '100109', label: '综艺' },
        { id: '100119', label: '动漫' },
        { id: '100150', label: '少儿' }
    ];
    var channelMap = {};
    for (var i = 0; i < CHANNELS.length; i++) channelMap[CHANNELS[i].id] = CHANNELS[i];
    var deviceGuid = 'tv' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    var pageContext = null;
    var contextChannel = '';
    var contextPage = 0;

    function pickText() {
        for (var i = 0; i < arguments.length; i++) {
            var v = arguments[i];
            if (typeof v === 'string' && v.trim()) return v.trim();
            if (typeof v === 'number' && v) return String(v);
        }
        return '';
    }

    function collectCards(cards, out, depth) {
        if (!cards || depth > 8) return;
        for (var i = 0; i < cards.length; i++) {
            var card = cards[i] || {};
            if (card.type === 'pc_carousel') continue;
            var p = card.params || {};
            var title = pickText(p.mz_title, p.title, p.title_pc, p.stitle_pc, p.card_name);
            var cid = pickText(p.cid);
            if (title && cid) {
                var image = pickText(p.pic_276x386, p.image_url_vertical, p.pic_750x422, p.image_url, p.cover);
                var badge = pickText(p.episode_updated, p.badge);
                var sub = pickText(p.stitle_pc, p.topic_label, p.area_name, p.main_genre, p.year, p.sub_title);
                out.push({
                    id: cid + '|' + title,
                    title: title,
                    image: TV.toHttps(image),
                    badge: badge,
                    sub: sub,
                    kind: 'series',
                    raw: { cid: cid, title: title, image: image, sub: sub }
                });
            }
            var children = card.children_list || {};
            for (var key in children) {
                if (!Object.prototype.hasOwnProperty.call(children, key)) continue;
                var group = children[key];
                if (group && Array.isArray(group.cards)) collectCards(group.cards, out, depth + 1);
            }
        }
    }

    function fetchChannel(ctx) {
        var channel = channelMap[ctx.channelId] || CHANNELS[0];
        if (ctx.page <= 1) {
            pageContext = null;
            contextChannel = channel.id;
            contextPage = 0;
        } else if (contextChannel !== channel.id || contextPage !== ctx.page - 1) {
            pageContext = null;
        }
        var body = JSON.stringify({
            page_params: {
                page_type: 'channel',
                page_id: channel.id,
                scene: 'channel',
                new_mark_label_enabled: '1',
                vl_to_mvl: '',
                ad_exp_ids: '',
                ams_cookies: '',
                ad_trans_data: '{}',
                skip_privacy_types: '0',
                support_click_scan: '1'
            },
            page_bypass_params: {
                params: {
                    platform_id: '2',
                    caller_id: '3000010',
                    data_mode: 'default',
                    user_mode: 'default',
                    specified_strategy: '',
                    page_type: 'channel',
                    page_id: channel.id,
                    scene: 'channel',
                    new_mark_label_enabled: '1'
                },
                scene: 'channel',
                app_version: '',
                abtest_bypass_id: deviceGuid
            },
            page_context: pageContext
        });
        var url = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage' +
            '?video_appid=3000010&vversion_platform=2&vdevice_guid=' + encodeURIComponent(deviceGuid);
        return TV.fetchJson(url, { body: body, referer: 'https://v.qq.com/' }).then(function (d) {
            var data = (d && d.data) || {};
            pageContext = data.page_context || null;
            contextChannel = channel.id;
            contextPage = ctx.page;
            var cards = [];
            collectCards(data.CardList || [], cards, 0);
            var seen = {};
            var unique = [];
            for (var i = 0; i < cards.length; i++) {
                if (seen[cards[i].id]) continue;
                seen[cards[i].id] = true;
                unique.push(cards[i]);
            }
            var items = unique.slice(0, PAGE_SIZE);
            var hasNext = !!data.has_next_page || (items.length >= PAGE_SIZE && !!pageContext);
            return { items: items, hasNext: hasNext, totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0)) };
        });
    }

    function formatDuration(seconds) {
        seconds = Number(seconds);
        if (!seconds || seconds <= 0) return '';
        var m = Math.floor(seconds / 60);
        var s = Math.floor(seconds % 60);
        return TV.pad2(m) + ':' + TV.pad2(s);
    }

    function fetchSearch(ctx) {
        var body = JSON.stringify({
            version: '8.2.96',
            clientType: 1,
            filterValue: '',
            uuid: deviceGuid,
            retry: 0,
            query: ctx.keyword,
            pagenum: ctx.page,
            pagesize: PAGE_SIZE,
            featureList: ['DEFAULT_FEFEATURE'],
            isSmartBox: 1
        });
        var url = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.HttpMobileRecall/MbSearchHttp';
        return TV.fetchJson(url, { body: body, referer: 'https://v.qq.com/' }).then(function (d) {
            var data = (d && d.data) || {};
            var normal = data.normalList || {};
            var list = normal.itemList || [];
            var items = [];
            for (var i = 0; i < list.length; i++) {
                var item = list[i] || {};
                var vi = item.videoInfo;
                if (!vi) continue;
                var doc = item.doc || {};
                var vd = vi.videoDoc || {};
                var vid = pickText(doc.id, vd.id, vi.vid);
                if (!vid) continue;
                var title = TV.stripHtml(vi.title || '');
                if (!title) continue;
                var cid = pickText(vd.cid);
                var image = TV.toHttps(vi.imgUrl || vi.img || '');
                var badge = formatDuration(vd.timeLong);
                var sub = pickText(vi.typeName, vd.uploader, vi.views);
                items.push({
                    id: vid,
                    title: title,
                    image: image,
                    badge: badge,
                    sub: sub,
                    kind: 'single',
                    raw: { vid: vid, cid: cid }
                });
                if (items.length >= PAGE_SIZE) break;
            }
            var hasNext = list.length >= PAGE_SIZE;
            return {
                items: items,
                hasNext: hasNext,
                totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0))
            };
        });
    }

    // ---------- 腾讯选集（详情页接口，每批约 30 集） ----------
    function fetchDetailChunk(cid, vid) {
        var body = JSON.stringify({
            page_params: {
                ad_wechat_authorization_status: '0',
                req_from: 'web_vsite',
                ad_exp_ids: '',
                pc_sdk_version: '',
                pc_oaid: '',
                new_mark_label_enabled: '1',
                pc_device_info: '',
                support_pc_yyb_mobile_app_engine: '0',
                pc_wegame_version: '',
                cid: cid,
                vid: vid || '',
                history_vid: '',
                is_pc_new_detail_page: '0',
                is_from_web_flyflow: '1',
                lid: ''
            },
            page_bypass_params: {
                params: { caller_id: '3000010', platform_id: '2' },
                scene: 'desk_detail',
                app_version: '',
                abtest_bypass_id: deviceGuid
            },
            page_context: {}
        });
        var url = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage' +
            '?video_appid=3000010&vversion_platform=2&vversion_name=8.5.96&vdevice_guid=' +
            encodeURIComponent(deviceGuid);
        return TV.fetchJson(url, { body: body, referer: 'https://v.qq.com/' }).then(function (d) {
            var cards = (d && d.data && d.data.CardList) || [];
            var list = [];
            for (var i = 0; i < cards.length; i++) {
                var card = cards[i] || {};
                if (card.type !== 'pc_web_episode_list') continue;
                var groups = card.children_list || {};
                for (var key in groups) {
                    if (!Object.prototype.hasOwnProperty.call(groups, key)) continue;
                    var group = groups[key];
                    var arr = (group && group.cards) || [];
                    for (var j = 0; j < arr.length; j++) {
                        var p = (arr[j] && arr[j].params) || {};
                        var evid = pickText(p.vid);
                        if (!evid) continue;
                        var idx = Number(p['card_render@item_idx']);
                        if (isNaN(idx)) idx = list.length;
                        list.push({
                            idx: idx,
                            title: pickText(p.title),
                            playTitle: pickText(p.play_title, p.union_title),
                            vid: evid
                        });
                    }
                }
            }
            list.sort(function (a, b) { return a.idx - b.idx; });
            return list;
        });
    }

    function formatEpisodeTitle(raw, playTitle) {
        var t = raw || '';
        var sub = playTitle || t;
        if (/^\d+$/.test(t)) t = '第 ' + parseInt(t, 10) + ' 集';
        else if (!t) t = '正片';
        return { title: t, sub: sub };
    }

    var episodeCache = {};

    function fetchDetailEpisodes(cid) {
        var map = {};
        var order = [];
        function merge(chunk) {
            for (var i = 0; i < chunk.length; i++) {
                var x = chunk[i];
                if (!x || !x.vid || map[x.vid]) continue;
                map[x.vid] = x;
                order.push(x);
            }
        }
        return fetchDetailChunk(cid, '').then(function (first) {
            merge(first);
            return TV.fetchJson('https://node.video.qq.com/x/api/float_vinfo2?cid=' + encodeURIComponent(cid),
                { referer: 'https://v.qq.com/' }).then(function (d) {
                var vids = (d && d.c && d.c.video_ids) || [];
                var rounds = 0;
                function next() {
                    var missing = '';
                    for (var i = 0; i < vids.length; i++) {
                        if (vids[i] && !map[vids[i]]) { missing = vids[i]; break; }
                    }
                    if (!missing || rounds >= 3) return Promise.resolve();
                    rounds++;
                    return fetchDetailChunk(cid, missing).then(function (chunk) {
                        var before = order.length;
                        merge(chunk);
                        if (order.length === before) return;
                        return next();
                    }, function () {});
                }
                return next();
            }, function () {});
        }).then(function () {
            var eps = [];
            for (var i = 0; i < order.length; i++) {
                var f = formatEpisodeTitle(order[i].title, order[i].playTitle);
                eps.push({ title: f.title, sub: f.sub, vid: order[i].vid, cid: cid, playUrl: '' });
            }
            if (!eps.length) throw new Error('empty episodes');
            return eps;
        });
    }

    function getSeriesEpisodes(item) {
        var cid = item.raw && item.raw.cid;
        if (!cid) return Promise.reject(new Error('missing cid'));
        if (!episodeCache[cid]) {
            episodeCache[cid] = fetchDetailEpisodes(cid).then(function (eps) {
                return { episodes: eps };
            }, function (e) {
                delete episodeCache[cid];
                throw e;
            });
        }
        return episodeCache[cid];
    }

    // ---------- vinfo 解密（腾讯网页播放器同款算法） ----------
    var TC_GP = 32, TC_I1 = 126, TC_SC = TC_I1 - TC_GP + 1;
    var TC_O1 = 2166136261, TC_CQ = 16777619, TC_DE = 64, TC_DQ = 2654435761;
    var TC_FQ = 608135816, TC_PQ = 2242054355, TC_HQ = 320440878, TC_QQ = 57701188;
    var TC_UX = new Uint8Array(TC_SC);
    for (var tcInit = 0; tcInit < TC_SC; tcInit++) TC_UX[tcInit] = tcInit;

    function tcMq(str) {
        var t = TC_O1;
        for (var i = 0; i < str.length; i++) {
            t ^= str.charCodeAt(i);
            t = Math.imul(t, TC_CQ);
        }
        return (t >>> 0) || TC_O1;
    }

    function tcSu(e) {
        var t = e >>> 0;
        t ^= t >>> 16;
        t = Math.imul(t, 2146121005);
        t ^= t >>> 15;
        t = Math.imul(t, 2221713035);
        t ^= t >>> 16;
        return (t >>> 0) || TC_O1;
    }

    function tcVq(e, scratch, state) {
        var i = scratch;
        i.set(TC_UX);
        var s = tcSu(e ^ TC_FQ);
        var a = tcSu(e ^ TC_PQ);
        var u = tcSu(e ^ TC_HQ);
        var l = tcSu(e ^ TC_QQ);
        for (var c = TC_SC - 1; c > 0; c--) {
            s >>>= 0; a >>>= 0; u >>>= 0; l >>>= 0;
            var d = (((s + a) | 0) + l) | 0;
            l = (l + 1) | 0;
            s = a ^ (a >>> 9);
            a = (u + (u << 3)) | 0;
            u = ((u << 21) | (u >>> 11)) >>> 0;
            u = (u + d) | 0;
            var f = (d >>> 0) % (c + 1);
            var tmp = i[c]; i[c] = i[f]; i[f] = tmp;
        }
        for (var j = 0; j < TC_SC; j++) {
            var dd = TC_GP + j;
            var ff = TC_GP + i[j];
            state[ff] = dd & 0xff;
        }
    }

    function tcBytesToString(bytes, start, end) {
        if (start == null) start = 0;
        if (end == null) end = bytes.length;
        var out = '';
        for (var i = start; i < end; i += 8192) {
            var chunk = bytes.subarray(i, Math.min(i + 8192, end));
            var part = '';
            for (var j = 0; j < chunk.length; j++) part += String.fromCharCode(chunk[j]);
            out += part;
        }
        return out;
    }

    function tcDecrypt(enc, key, salt) {
        if (!key || !salt) return enc;
        var len = enc.length;
        var out = new Uint8Array(len);
        var escapedIdx = [];
        var escapedChar = [];
        var u = tcMq(key + ':salt:' + salt);
        var scratch = new Uint8Array(TC_SC);
        var state = new Uint8Array(TC_I1 + 1);
        var d = tcSu(u ^ 2779096485) & 255;
        for (var h = 0; h < len; h += TC_DE) {
            var block = h >>> 6;
            var b = tcSu(u ^ Math.imul(block + 1, TC_DQ) ^ d);
            tcVq(b, scratch, state);
            var end = Math.min(h + TC_DE, len);
            var g = d;
            for (var idx = h; idx < end; idx++) {
                var code = enc.charCodeAt(idx);
                if (code > 255) {
                    out[idx] = 0;
                    escapedIdx.push(idx);
                    escapedChar.push(enc.charAt(idx));
                    g = (g + (code & 255)) & 255;
                    continue;
                }
                var w = code;
                if (code >= TC_GP && code <= TC_I1) w = state[code];
                out[idx] = w;
                g = (g + w) & 255;
            }
            d = g;
        }
        if (!escapedIdx.length) return tcBytesToString(out);
        var result = '';
        var pos = 0;
        for (var k = 0; k < escapedIdx.length; k++) {
            var at = escapedIdx[k];
            result += tcBytesToString(out, pos, at) + escapedChar[k];
            pos = at + 1;
        }
        return result + tcBytesToString(out, pos);
    }

    // ---------- 获取播放地址 ----------
    var DEFAULT_VINFO_CONFIG = {
        playerVersion: '1.80.0',
        adVersion: '4.4.8',
        vinfoProtoVer: '9',
        adProtoVer: '2026091701',
        vinfoProxyDomain: 'vd6.l.qq.com',
        xs: 'iqbQcbYJxf1suXsyvwKDLK4y'
    };
    var vinfoConfig = null;

    function randomGuid() {
        var s = '';
        for (var i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
        return s;
    }

    function cookieValue(cookies, name) {
        if (!cookies) return '';
        var m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(cookies);
        return m ? m[1] : '';
    }

    function getVqqCookies() {
        return fetch('api?ck=v.qq.com', { method: 'GET', credentials: 'omit', cache: 'no-store' })
            .then(function (resp) { return resp.text(); })
            .then(function (text) {
                try { return JSON.parse(text).cookies || ''; } catch (e) { return ''; }
            }, function () { return ''; });
    }

    function getVinfoConfig(cid, vid) {
        if (vinfoConfig) return Promise.resolve(vinfoConfig);
        var url = cid
            ? 'https://v.qq.com/x/cover/' + encodeURIComponent(cid) + '/' + encodeURIComponent(vid) + '.html'
            : 'https://v.qq.com/x/page/' + encodeURIComponent(vid) + '.html';
        return TV.fetchText(url, { referer: 'https://v.qq.com/' }).then(function (html) {
            var m = /"vinfoConfig"\s*:\s*(\{[^{}]*\})/.exec(html || '');
            if (m) {
                try {
                    var cfg = JSON.parse(m[1]);
                    if (cfg && cfg.xs) {
                        vinfoConfig = {
                            playerVersion: cfg.playerVersion || DEFAULT_VINFO_CONFIG.playerVersion,
                            adVersion: cfg.adVersion || DEFAULT_VINFO_CONFIG.adVersion,
                            vinfoProtoVer: cfg.vinfoProtoVer || DEFAULT_VINFO_CONFIG.vinfoProtoVer,
                            adProtoVer: cfg.adProtoVer || DEFAULT_VINFO_CONFIG.adProtoVer,
                            vinfoProxyDomain: cfg.vinfoProxyDomain || DEFAULT_VINFO_CONFIG.vinfoProxyDomain,
                            xs: cfg.xs
                        };
                        return vinfoConfig;
                    }
                } catch (e) {}
            }
            return DEFAULT_VINFO_CONFIG;
        }, function () {
            return DEFAULT_VINFO_CONFIG;
        });
    }

    function extractStream(info) {
        if (!info) return null;
        var vi = info.vl && info.vl.vi && info.vl.vi[0];
        if (!vi) return null;
        var uiList = (vi.ul && vi.ul.ui) || [];
        var base = '';
        for (var i = 0; i < uiList.length; i++) {
            if (uiList[i] && uiList[i].url) { base = uiList[i].url; break; }
        }
        if (!base) return null;
        var fn = vi.fn || '';
        var vkey = vi.fvkey || '';
        var url = '';
        var kind = 'file';
        if (/\.m3u8(\?|$)/i.test(base)) {
            url = base;
            kind = 'hls';
        } else if (/\.ts$/i.test(fn)) {
            url = base + fn + '.m3u8?ver=4';
            kind = 'hls';
        } else if (/\.mp4$/i.test(fn)) {
            url = base + fn + (vkey ? '?vkey=' + encodeURIComponent(vkey) : '');
            kind = 'file';
        } else if (fn) {
            url = base + fn + (vkey ? '?vkey=' + encodeURIComponent(vkey) : '');
            kind = /\.m3u8/i.test(fn) ? 'hls' : 'file';
        } else {
            return null;
        }
        return { url: url, kind: kind };
    }

    function errorMessage(err, info) {
        var msg = (err && err.message) || (info && info.msg) || '';
        if (/会员|VIP|付费|登录|login/i.test(msg)) return '该内容需要会员登录后播放';
        if (/地区|版权|限制/.test(msg)) return '该内容受版权或地区限制，暂不可播放';
        if (msg) return msg;
        return '播放地址获取失败，请重试';
    }

    function startPlayback(stream, title, pageApi) {
        var bridge = window.TVBro;
        if (bridge && typeof bridge.playVideo === 'function') {
            try {
                bridge.playVideo(stream.url, title || '', stream.kind);
                pageApi.hideStatus();
                return;
            } catch (e) {}
        }
        pageApi.hideStatus();
        location.href = stream.url;
    }

    function playVid(cid, vid, title, pageApi) {
        cid = cid || '';
        if (!vid) {
            pageApi.showStatus('缺少视频信息，无法播放', true, false);
            return;
        }
        pageApi.showStatus('正在获取播放地址…', false, false);
        var configPromise = getVinfoConfig(cid, vid);
        var cookiePromise = getVqqCookies();
        Promise.all([configPromise, cookiePromise]).then(function (res) {
            var cfg = res[0] || DEFAULT_VINFO_CONFIG;
            var rawCookies = res[1] || '';
            var guid = cookieValue(rawCookies, 'video_guid') || randomGuid();
            var vuid = cookieValue(rawCookies, 'v_vuserid') ||
                cookieValue(rawCookies, 'vqq_vuserid') ||
                cookieValue(rawCookies, 'vuserid') || '';
            var parts = [];
            if (!cookieValue(rawCookies, 'video_guid')) parts.push('video_guid=' + guid);
            if (!cookieValue(rawCookies, 'qq_domain_video_guid_verify')) {
                parts.push('qq_domain_video_guid_verify=' + guid);
            }
            if (rawCookies) parts.push(rawCookies);
            var href = cid
                ? 'https://v.qq.com/x/cover/' + cid + '/' + vid + '.html'
                : 'https://v.qq.com/x/page/' + vid + '.html';
            var body = JSON.stringify({
                cid: cid,
                vid: vid,
                vqqcookie: parts.join('; '),
                playParams: {},
                vinfoParams: {
                    playerVersion: cfg.playerVersion,
                    adVersion: cfg.adVersion,
                    href: href,
                    vinfoProtoVer: cfg.vinfoProtoVer,
                    adProtoVer: cfg.adProtoVer,
                    defn: 'shd'
                }
            });
            var proxy = 'https://' + (cfg.vinfoProxyDomain || 'vd6.l.qq.com') + '/vinfo_proxy';
            return TV.fetchJson(proxy, { body: body, referer: 'https://v.qq.com/' }).then(function (d) {
                var data = (d && d.data) || {};
                var ph = data.proxyhttp || {};
                if (!ph.vinfo) {
                    pageApi.showStatus(errorMessage({ message: (d && (d.message || d.msg)) || '' }), true, false);
                    return;
                }
                var plain = ph.vinfo;
                if (ph.enc) {
                    if (ph.enc !== 1) throw new Error('不支持的视频信息版本');
                    plain = tcDecrypt(ph.vinfo, (vuid || 'guest') + guid + cid + vid + (data.flowid || ''), cfg.xs);
                }
                var info = null;
                try { info = JSON.parse(plain); } catch (e) { throw new Error('播放信息解析失败'); }
                var stream = extractStream(info);
                if (!stream) {
                    pageApi.showStatus(errorMessage(null, info), true, false);
                    return;
                }
                startPlayback(stream, title, pageApi);
            });
        }).catch(function (err) {
            pageApi.showStatus(errorMessage(err), true, false);
        });
    }

    TV.createPage({
        brand: '腾讯视频',
        logoText: '腾讯',
        channels: CHANNELS,
        search: true,
        pageSize: PAGE_SIZE,
        fetchList: function (ctx) {
            if (ctx.mode === 'search') return fetchSearch(ctx);
            return fetchChannel(ctx);
        },
        loadEpisodes: function (item) {
            return getSeriesEpisodes(item);
        },
        onItemClick: function (item, pageApi) {
            if (item.kind === 'single') {
                playVid(item.raw && item.raw.cid, item.raw && item.raw.vid, item.title, pageApi);
                return false;
            }
            if (item.kind === 'series') {
                pageApi.hideStatus();
                getSeriesEpisodes(item).then(function (res) {
                    var eps = (res && res.episodes) || [];
                    if (eps.length <= 1 && eps[0]) {
                        playVid(item.raw && item.raw.cid, eps[0].vid, item.title, pageApi);
                    } else {
                        pageApi.openEpisodes(item);
                    }
                }, function () {
                    pageApi.showStatus('剧集加载失败，请重试', true, false);
                });
                return false;
            }
            return undefined;
        },
        onEpisodeClick: function (ep, pageApi) {
            playVid(ep.cid, ep.vid, ep.sub || ep.title, pageApi);
            return false;
        }
    });
})();
