(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var CHANNELS = [
        { id: 'PG00000022', label: '推荐' },
        { id: 'PG00000021', label: '影视' },
        { id: 'PG00000004', label: '电视直播' },
        { id: 'PG00000020', label: '赛事' }
    ];
    var pageCache = {};
    var pageLoading = {};

    function pickText() {
        for (var i = 0; i < arguments.length; i++) {
            var v = arguments[i];
            if (typeof v === 'string' && v.trim()) return v.trim();
            if (typeof v === 'number' && v) return String(v);
        }
        return '';
    }

    function fieldStrings(msg, f) {
        var out = [];
        if (!msg) return out;
        for (var i = 0; i < msg.length; i++) {
            if (msg[i].f === f && typeof msg[i].str === 'string') out.push(msg[i].str);
        }
        return out;
    }

    function fieldNumbers(msg, f) {
        var out = [];
        if (!msg) return out;
        for (var i = 0; i < msg.length; i++) {
            if (msg[i].f === f && msg[i].w === 0) out.push(msg[i].v);
        }
        return out;
    }

    function isImage(url) {
        return typeof url === 'string' && url.indexOf('http') === 0;
    }

    function collectCards(tree, pageId) {
        var out = [];
        var seen = {};
        var isLivePage = pageId === 'PG00000004';

        function addLive(msg) {
            var name = pickText(fieldStrings(msg, 2)[0]);
            var id = pickText(fieldStrings(msg, 4)[0], fieldNumbers(msg, 4)[0]);
            var image = pickText(fieldStrings(msg, 5)[0], fieldStrings(msg, 13)[0]);
            if (!name || !id || !isImage(image)) return;
            var key = 'live:' + id;
            if (seen[key]) return;
            seen[key] = true;
            out.push({
                id: key,
                title: name,
                image: TV.toHttps(image),
                badge: '直播',
                sub: '',
                kind: 'single',
                playUrl: 'https://www.yangshipin.cn/tv?pid=' + encodeURIComponent(id),
                raw: { pid: id, title: name }
            });
        }

        function addVod(msg) {
            var type = pickText(fieldStrings(msg, 2)[0]);
            var title = pickText(fieldStrings(msg, 3)[0]);
            var sub = pickText(fieldStrings(msg, 4)[0]);
            var image = pickText(fieldStrings(msg, 5)[0]);
            var albumId = pickText(fieldStrings(msg, 13)[0]);
            var liveId = pickText(fieldNumbers(msg, 14)[0], fieldStrings(msg, 14)[0]);
            var badge = pickText(fieldStrings(msg, 24)[0]);
            if (!title || !isImage(image)) return;
            if (type === 'album' && albumId) {
                var key = 'album:' + albumId;
                if (seen[key]) return;
                seen[key] = true;
                out.push({
                    id: key,
                    title: title,
                    image: TV.toHttps(image),
                    badge: badge,
                    sub: sub,
                    kind: 'single',
                    playUrl: 'https://www.yangshipin.cn/video/home?vid=' + encodeURIComponent(albumId),
                    raw: { vid: albumId, title: title }
                });
            } else if (type === 'tv-live' && liveId) {
                var liveKey = 'tvlive:' + liveId;
                if (seen[liveKey]) return;
                seen[liveKey] = true;
                out.push({
                    id: liveKey,
                    title: title,
                    image: TV.toHttps(image),
                    badge: badge || '直播',
                    sub: sub,
                    kind: 'single',
                    playUrl: 'https://www.yangshipin.cn/tv?pid=' + encodeURIComponent(liveId),
                    raw: { pid: liveId, title: title }
                });
            }
        }

        function walk(fields, depth) {
            if (!fields || depth > 16) return;
            if (isLivePage) {
                var marker = fieldStrings(fields, 1)[0];
                if (marker === 'tv-channel-list') addLive(fields);
                else addLiveIfShape(fields);
            } else {
                var type = pickText(fieldStrings(fields, 2)[0]);
                if (type === 'album' || type === 'tv-live') addVod(fields);
            }
            for (var i = 0; i < fields.length; i++) {
                if (fields[i].msg) walk(fields[i].msg, depth + 1);
            }
        }

        function addLiveIfShape(fields) {
            var name = fieldStrings(fields, 2)[0];
            var id = fieldNumbers(fields, 4)[0];
            var image = fieldStrings(fields, 5)[0];
            if (typeof name === 'string' && id && isImage(image) && !fieldStrings(fields, 3).length) {
                addLive(fields);
            }
        }

        walk(tree, 0);
        return out;
    }

    function slicePage(pageId, page) {
        var all = pageCache[pageId] || [];
        var start = (page - 1) * PAGE_SIZE;
        var items = all.slice(start, start + PAGE_SIZE);
        var hasNext = start + PAGE_SIZE < all.length;
        return {
            items: items,
            hasNext: hasNext,
            totalPages: Math.max(1, Math.ceil(all.length / PAGE_SIZE))
        };
    }

    function fetchList(ctx) {
        var pageId = ctx.channelId;
        if (pageCache[pageId]) {
            return Promise.resolve(slicePage(pageId, ctx.page));
        }
        if (pageLoading[pageId]) {
            return pageLoading[pageId].then(function () {
                return slicePage(pageId, ctx.page);
            });
        }
        var url = 'https://capi.yangshipin.cn/api/oms/pc/page/' + encodeURIComponent(pageId);
        pageLoading[pageId] = TV.fetchBinary(url, {
            referer: 'https://www.yangshipin.cn/'
        }).then(function (buffer) {
            var bytes = new Uint8Array(buffer);
            var tree = TV.pb.decodeTree(bytes);
            pageCache[pageId] = collectCards(tree, pageId);
            delete pageLoading[pageId];
        }, function (err) {
            delete pageLoading[pageId];
            throw err;
        });
        return pageLoading[pageId].then(function () {
            return slicePage(pageId, ctx.page);
        });
    }

    TV.createPage({
        brand: '央视频',
        logoText: '央视频',
        channels: CHANNELS,
        search: false,
        pageSize: PAGE_SIZE,
        fetchList: fetchList
    });
})();
