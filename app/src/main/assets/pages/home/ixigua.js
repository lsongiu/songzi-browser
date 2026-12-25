(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var CHANNELS = [
        { id: 'feed', label: '推荐' },
        { id: 'movie', label: '电影' },
        { id: 'tv', label: '电视剧' },
        { id: 'variety', label: '综艺' },
        { id: 'anime', label: '动漫' },
        { id: 'child', label: '少儿' }
    ];

    function pickText() {
        for (var i = 0; i < arguments.length; i++) {
            var v = arguments[i];
            if (typeof v === 'string' && v.trim()) return v.trim();
            if (typeof v === 'number' && v) return String(v);
        }
        return '';
    }

    function pickImage(v) {
        if (!v) return '';
        if (typeof v === 'string') return v;
        if (Array.isArray(v)) {
            for (var i = 0; i < v.length; i++) {
                var u = pickImage(v[i]);
                if (u) return u;
            }
            return '';
        }
        if (typeof v === 'object') {
            return pickText(v.url, v.url_list && v.url_list[0], v.uri, v.src, v.image_url);
        }
        return '';
    }

    var CONTAINER_KEYS = ['video_detail', 'videoDetail', 'share_info', 'shareInfo', 'video_info', 'videoInfo', 'content', 'card', 'item', 'video', 'data'];

    function findIn(obj, keys, isImage) {
        if (!obj || typeof obj !== 'object') return '';
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (obj[k] != null) {
                var v = isImage ? pickImage(obj[k]) : pickText(obj[k]);
                if (v) return v;
            }
        }
        for (var j = 0; j < CONTAINER_KEYS.length; j++) {
            var sub = obj[CONTAINER_KEYS[j]];
            if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
                var found = findIn(sub, keys, isImage);
                if (found) return found;
            }
        }
        return '';
    }

    function formatDuration(v) {
        if (v == null) return '';
        if (typeof v === 'string' && v.indexOf(':') >= 0) return v;
        var seconds = Number(v);
        if (!seconds || seconds <= 0) return '';
        if (seconds > 10000) seconds = seconds / 1000;
        var m = Math.floor(seconds / 60);
        var s = Math.floor(seconds % 60);
        return TV.pad2(m) + ':' + TV.pad2(s);
    }

    function buildPlayUrl(obj, id) {
        var direct = findIn(obj, ['share_url', 'shareUrl', 'source_url', 'sourceUrl', 'url', 'display_url'], false);
        if (direct) {
            if (direct.indexOf('http') === 0) return direct;
            if (direct.charAt(0) === '/') return 'https://www.ixigua.com' + direct;
        }
        if (!id) return '';
        if (id.indexOf('http') === 0) return id;
        if (id.charAt(0) === '/') return 'https://www.ixigua.com' + id;
        return 'https://www.ixigua.com/' + id;
    }

    function extractCards(root) {
        var out = [];
        var seen = {};
        function add(obj) {
            var title = findIn(obj, ['title', 'video_title', 'display_name', 'album_title', 'titleText'], false);
            if (!title) return false;
            var image = findIn(obj, ['image_url', 'large_image_url', 'cover_image_url', 'poster_url', 'cover', 'pic', 'img', 'thumb_url', 'poster', 'coverUrl', 'imageUrl'], true);
            if (!image) return false;
            var id = findIn(obj, ['video_id', 'item_id', 'group_id', 'group_id_str', 'album_id', 'movie_id', 'id', 'source_url', 'share_url'], false);
            if (!id) return false;
            var playUrl = buildPlayUrl(obj, id);
            if (!playUrl) return false;
            var key = id + '|' + title;
            if (seen[key]) return true;
            seen[key] = true;
            var badge = formatDuration(findIn(obj, ['duration', 'video_duration', 'play_duration'], false));
            var sub = findIn(obj, ['source', 'user_name', 'userName', 'author', 'author_name', 'uploader', 'description', 'desc'], false);
            out.push({
                id: key,
                title: TV.stripHtml(title),
                image: TV.toHttps(image),
                badge: badge,
                sub: TV.stripHtml(sub).slice(0, 40),
                kind: 'single',
                playUrl: playUrl,
                raw: { id: id, title: title }
            });
            return true;
        }
        function walk(o, depth) {
            if (!o || depth > 12) return;
            if (Array.isArray(o)) {
                for (var i = 0; i < o.length; i++) walk(o[i], depth + 1);
                return;
            }
            if (typeof o !== 'object') return;
            if (add(o)) return;
            for (var k in o) {
                if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
                var v = o[k];
                if (v && typeof v === 'object') walk(v, depth + 1);
            }
        }
        walk(root, 0);
        return out;
    }

    function tryJson(urls, index, referer) {
        if (index >= urls.length) return Promise.reject(new Error('all endpoints failed'));
        return TV.fetchJson(urls[index], { referer: referer }).then(function (data) {
            var cards = extractCards(data);
            if (!cards.length) return tryJson(urls, index + 1, referer);
            return { data: data, cards: cards, url: urls[index] };
        }, function () {
            return tryJson(urls, index + 1, referer);
        });
    }

    function channelUrls(ctx) {
        var id = ctx.channelId;
        var page = ctx.page;
        if (id === 'feed') {
            return [
                'https://www.ixigua.com/api/videov2/feed/0?channel=0&count=20',
                'https://www.ixigua.com/api/pc/feed/?category=video&utm_source=toutiao'
            ];
        }
        if (id === 'movie') {
            return [
                'https://www.ixigua.com/cinema/api/cinema/get_movie_list?page=' + page + '&size=' + PAGE_SIZE,
                'https://www.ixigua.com/api/pc/feed/?category=subv_xg_movie&utm_source=toutiao',
                'https://www.ixigua.com/api/videov2/feed/0?channel=1&count=20'
            ];
        }
        var map = {
            tv: ['subv_xg_tv', 'subv_xg_drama'],
            variety: ['subv_xg_variety'],
            anime: ['subv_xg_anime'],
            child: ['subv_xg_child']
        };
        var cats = map[id] || ['video'];
        var urls = [];
        for (var i = 0; i < cats.length; i++) {
            urls.push('https://www.ixigua.com/api/pc/feed/?category=' + cats[i] + '&utm_source=toutiao');
        }
        urls.push('https://www.ixigua.com/api/videov2/feed/0?channel=0&count=20');
        return urls;
    }

    function fetchChannel(ctx) {
        var urls = channelUrls(ctx);
        return tryJson(urls, 0, 'https://www.ixigua.com/').then(function (res) {
            var items = res.cards.slice(0, PAGE_SIZE);
            var hasNext = false;
            if (ctx.channelId === 'movie') {
                var all = res.cards;
                var start = (ctx.page - 1) * PAGE_SIZE;
                items = all.slice(start, start + PAGE_SIZE);
                hasNext = start + PAGE_SIZE < all.length;
            }
            return {
                items: items,
                hasNext: hasNext,
                totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0))
            };
        });
    }

    function fetchSearch(ctx) {
        var offset = (ctx.page - 1) * PAGE_SIZE;
        var kw = encodeURIComponent(ctx.keyword);
        var urls = [
            'https://www.ixigua.com/api/search/v1/search/?keyword=' + kw + '&offset=' + offset + '&count=' + PAGE_SIZE,
            'https://www.ixigua.com/api/search/v1/search/?keyword=' + kw + '&offset=' + offset + '&count=' + PAGE_SIZE + '&pd=synthesis'
        ];
        return tryJson(urls, 0, 'https://www.ixigua.com/').then(function (res) {
            var items = res.cards.slice(0, PAGE_SIZE);
            var hasNext = res.cards.length >= PAGE_SIZE;
            return {
                items: items,
                hasNext: hasNext,
                totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0))
            };
        });
    }

    TV.createPage({
        brand: '西瓜视频',
        logoText: '西瓜',
        channels: CHANNELS,
        search: true,
        pageSize: PAGE_SIZE,
        fetchList: function (ctx) {
            if (ctx.mode === 'search') return fetchSearch(ctx);
            return fetchChannel(ctx);
        }
    });
})();
