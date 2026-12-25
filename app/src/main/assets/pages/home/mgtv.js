(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var SEARCH_SECRET = 'xHAa3YZflWLogZUOzl';
    var CHANNELS = [
        { id: '130', label: '电视剧' },
        { id: '131', label: '电影' },
        { id: '144', label: '综艺' },
        { id: '132', label: '动漫' },
        { id: '133', label: '少儿' },
        { id: '137', label: '纪录片' }
    ];
    var channelCache = {};
    var channelLoading = {};
    var did = uuid4();
    var signNonce = uuid4().replace(/-/g, '');

    function uuid4() {
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0;
            var v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    function pickText() {
        for (var i = 0; i < arguments.length; i++) {
            var v = arguments[i];
            if (typeof v === 'string' && v.trim()) return v.trim();
            if (typeof v === 'number' && v) return String(v);
        }
        return '';
    }

    function playUrlOf(clipId, videoId) {
        return 'https://www.mgtv.com/b/' + encodeURIComponent(clipId) + '/' + encodeURIComponent(videoId) + '.html';
    }

    function normalizeChannelItem(item) {
        if (!item || typeof item !== 'object') return null;
        var title = pickText(item.title);
        if (!title) return null;
        var image = pickText(item.image, item.img, item.pic, item.cover);
        if (!image) return null;
        var jumpKind = Number(item.jumpKind || 0);
        var jumpId = pickText(item.jumpId);
        var childId = pickText(item.childId);
        var jumpUrl = pickText(item.jumpUrl);
        var clipId = jumpId;
        var videoId = childId;
        if (jumpUrl && jumpUrl.indexOf('imgotv://') === 0) {
            var cm = /clipId=([^&]+)/.exec(jumpUrl);
            var vm = /videoId=([^&]+)/.exec(jumpUrl);
            if (cm) clipId = cm[1];
            if (vm) videoId = vm[1];
        }
        if (!clipId) return null;
        var badge = pickText(item.rtCornerText, item.cornerText);
        var sub = pickText(item.subTitle, item.desc);
        if (jumpKind === 1) {
            return {
                id: 'series:' + clipId,
                title: title,
                image: TV.toHttps(image),
                badge: badge,
                sub: sub,
                kind: 'series',
                raw: { clipId: clipId, videoId: videoId, title: title }
            };
        }
        if (!videoId) return null;
        return {
            id: 'video:' + clipId + ':' + videoId,
            title: title,
            image: TV.toHttps(image),
            badge: badge,
            sub: sub,
            kind: 'single',
            playUrl: playUrlOf(clipId, videoId),
            raw: { clipId: clipId, videoId: videoId, title: title }
        };
    }

    function collectChannelItems(data) {
        var out = [];
        var seen = {};
        function add(item) {
            var normalized = normalizeChannelItem(item);
            if (!normalized || seen[normalized.id]) return;
            seen[normalized.id] = true;
            out.push(normalized);
        }
        function walk(o, depth) {
            if (!o || depth > 10) return;
            if (Array.isArray(o)) {
                for (var i = 0; i < o.length; i++) walk(o[i], depth + 1);
                return;
            }
            if (typeof o !== 'object') return;
            if (typeof o.title === 'string' && (o.image || o.img || o.pic || o.cover) &&
                (o.jumpKind !== undefined || o.jumpId !== undefined || o.jumpUrl !== undefined)) {
                add(o);
                return;
            }
            for (var key in o) {
                if (Object.prototype.hasOwnProperty.call(o, key)) walk(o[key], depth + 1);
            }
        }
        walk(data, 0);
        return out;
    }

    function sliceChannel(channelId, page) {
        var all = channelCache[channelId] || [];
        var start = (page - 1) * PAGE_SIZE;
        var items = all.slice(start, start + PAGE_SIZE);
        var hasNext = start + PAGE_SIZE < all.length;
        return {
            items: items,
            hasNext: hasNext,
            totalPages: Math.max(1, Math.ceil(all.length / PAGE_SIZE))
        };
    }

    function fetchChannel(ctx) {
        var channelId = ctx.channelId;
        if (channelCache[channelId]) {
            return Promise.resolve(sliceChannel(channelId, ctx.page));
        }
        if (channelLoading[channelId]) {
            return channelLoading[channelId].then(function () {
                return sliceChannel(channelId, ctx.page);
            });
        }
        var url = 'https://dc.bz.mgtv.com/dynamic/v1/channel/index/0/0/0/1000000/0/0/7/' +
            encodeURIComponent(channelId) + '?type=7&version=5.0&_support=1000000&ageMode=0';
        channelLoading[channelId] = TV.fetchJson(url, {
            mobile: true,
            referer: 'https://m.mgtv.com/'
        }).then(function (data) {
            channelCache[channelId] = collectChannelItems(data);
            delete channelLoading[channelId];
        }, function (err) {
            delete channelLoading[channelId];
            throw err;
        });
        return channelLoading[channelId].then(function () {
            return sliceChannel(channelId, ctx.page);
        });
    }

    function buildSearchUrl(keyword, page) {
        var timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        var params = {
            allowedRC: '1',
            src: 'mgtv',
            did: did,
            timestamp: timestamp,
            signVersion: '1',
            signNonce: signNonce,
            q: keyword,
            pn: String(page),
            pc: String(PAGE_SIZE),
            uid: '',
            corr: '1',
            _support: '10000000'
        };
        var keys = Object.keys(params).sort(function (a, b) {
            return a.localeCompare(b);
        });
        var signParts = [];
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            var value = params[key];
            if (typeof value === 'string' && !value.trim()) continue;
            signParts.push(encodeURI(key) + '=' + encodeURI(String(value)));
        }
        var signature = TV.md5(SEARCH_SECRET + signParts.join('&') + SEARCH_SECRET);
        var query = [];
        var order = ['allowedRC', 'src', 'did', 'timestamp', 'signVersion', 'signNonce', 'q', 'pn', 'pc', 'uid', 'corr', '_support'];
        for (var j = 0; j < order.length; j++) {
            var k = order[j];
            query.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])));
        }
        query.push('signature=' + signature);
        return 'https://mobileso.bz.mgtv.com/pc/search/v2?' + query.join('&');
    }

    function normalizeUrl(u) {
        u = pickText(u);
        if (!u) return '';
        if (u.indexOf('//') === 0) return 'https:' + u;
        return u;
    }

    function clipIdFromUrl(url) {
        if (!url) return '';
        var m = /\/h\/(\d+)/.exec(url) || /\/b\/(\d+)/.exec(url);
        return m ? m[1] : '';
    }

    function findMgtvUrl(dd) {
        var direct = normalizeUrl(dd && dd.url);
        if (direct.indexOf('mgtv.com') >= 0) return direct;
        var sources = (dd && dd.sourceList) || [];
        for (var i = 0; i < sources.length; i++) {
            var s = sources[i] || {};
            var url = normalizeUrl(s.url);
            if (url && (s.source === 'mgtv' || s.source === 'imgo' || url.indexOf('mgtv.com') >= 0)) return url;
        }
        return '';
    }

    function fetchSearch(ctx) {
        var url = buildSearchUrl(ctx.keyword, ctx.page);
        return TV.fetchJson(url, { referer: 'https://so.mgtv.com/' }).then(function (d) {
            if (!d || (d.code !== undefined && Number(d.code) !== 200)) {
                throw new Error('mgtv search failed');
            }
            var data = d.data || {};
            var contents = data.contents || [];
            var items = [];
            var seen = {};
            function addItem(item) {
                if (!item || seen[item.id]) return;
                seen[item.id] = true;
                items.push(item);
            }
            function addProgram(y, dd, typeName) {
                if (!y || typeof y !== 'object') return;
                var title = TV.stripHtml(pickText(y.title, y.hitTitle, dd.title, dd.hitTitle));
                if (!title) return;
                var sourceUrl = findMgtvUrl(y) || findMgtvUrl(dd);
                var videoList = Array.isArray(y.videoList) ? y.videoList : (Array.isArray(dd.videoList) ? dd.videoList : []);
                var firstVideo = videoList[0] || {};
                var firstUrl = normalizeUrl(firstVideo.url);
                var playUrl = sourceUrl || firstUrl;
                if (!playUrl) return;
                var clipId = clipIdFromUrl(playUrl) || clipIdFromUrl(firstUrl);
                var videoId = pickText(firstVideo.vid, firstVideo.videoId);
                if (!videoId && clipIdFromUrl(firstUrl)) {
                    var vm = /\/b\/\d+\/(\d+)\.html/.exec(firstUrl);
                    if (vm) videoId = vm[1];
                }
                var image = pickText(y.pic, dd.pic, firstVideo.pic);
                var badge = pickText(y.tabName, typeName === 'program' ? '综艺' : '');
                var story = TV.stripHtml(pickText(y.story, dd.story)).slice(0, 40);
                if (clipId) {
                    addItem({
                        id: 'series:' + clipId + ':' + title,
                        title: title,
                        image: TV.toHttps(image),
                        badge: badge,
                        sub: story,
                        kind: 'series',
                        raw: { clipId: clipId, videoId: videoId, title: title }
                    });
                } else {
                    addItem({
                        id: 'video:' + playUrl,
                        title: title,
                        image: TV.toHttps(image),
                        badge: badge,
                        sub: story,
                        kind: 'single',
                        playUrl: playUrl,
                        raw: { url: playUrl, title: title }
                    });
                }
            }
            for (var i = 0; i < contents.length && items.length < PAGE_SIZE; i++) {
                var item = contents[i] || {};
                var dd = item.data || {};
                var years = Array.isArray(dd.yearList) ? dd.yearList : [];
                if (years.length) {
                    for (var y = 0; y < years.length && items.length < PAGE_SIZE; y++) {
                        addProgram(years[y], dd, item.type);
                    }
                } else {
                    addProgram(dd, dd, item.type);
                }
            }
            var total = Number(data.totalHits || data.total || data.totalCount || data.totalNum || 0);
            var hasNext;
            var totalPages;
            if (typeof data.hasMore === 'boolean') {
                hasNext = data.hasMore;
                totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : Math.max(1, ctx.page + (hasNext ? 1 : 0));
            } else if (total > 0) {
                totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
                hasNext = ctx.page < totalPages;
            } else {
                hasNext = contents.length >= PAGE_SIZE;
                totalPages = Math.max(1, ctx.page + (hasNext ? 1 : 0));
            }
            return { items: items, hasNext: hasNext, totalPages: totalPages };
        });
    }

    function loadEpisodes(item) {
        var clipId = item.raw && item.raw.clipId;
        if (!clipId) return Promise.resolve({ fallbackPlayUrl: item.playUrl || '' });
        var url = 'https://pcweb.api.mgtv.com/variety/showlist?collection_id=' + encodeURIComponent(clipId) +
            '&page=1&size=100';
        return TV.fetchJson(url, { referer: 'https://www.mgtv.com/' }).then(function (d) {
            var data = (d && d.data) || {};
            var list = data.list || [];
            var eps = [];
            for (var i = 0; i < list.length; i++) {
                var it = list[i] || {};
                var path = pickText(it.url);
                var playUrl = '';
                if (path) {
                    if (path.indexOf('http') === 0) playUrl = path;
                    else playUrl = 'https://www.mgtv.com' + (path.charAt(0) === '/' ? path : '/' + path);
                } else if (it.clip_id && it.video_id) {
                    playUrl = playUrlOf(it.clip_id, it.video_id);
                } else if (clipId && it.video_id) {
                    playUrl = playUrlOf(clipId, it.video_id);
                }
                if (!playUrl) continue;
                eps.push({
                    title: pickText(it.t2, it.t1, it.title) || ('第 ' + (i + 1) + ' 集'),
                    sub: pickText(it.t1, it.subTitle),
                    playUrl: playUrl
                });
            }
            if (eps.length === 1) return { directPlayUrl: eps[0].playUrl };
            var fallback = item.playUrl || (item.raw && item.raw.videoId ? playUrlOf(clipId, item.raw.videoId) : '');
            return { episodes: eps, fallbackPlayUrl: fallback };
        });
    }

    TV.createPage({
        brand: '芒果TV',
        logoText: '芒果',
        channels: CHANNELS,
        search: true,
        pageSize: PAGE_SIZE,
        fetchList: function (ctx) {
            if (ctx.mode === 'search') return fetchSearch(ctx);
            return fetchChannel(ctx);
        },
        loadEpisodes: loadEpisodes
    });
})();
