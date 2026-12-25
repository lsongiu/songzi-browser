(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var CHANNELS = [
        { id: '1', label: '番剧', seasonType: 1 },
        { id: '2', label: '电影', seasonType: 2 },
        { id: '3', label: '纪录片', seasonType: 3 },
        { id: '4', label: '国创', seasonType: 4 },
        { id: '5', label: '电视剧', seasonType: 5 },
        { id: '7', label: '综艺', seasonType: 7 }
    ];
    var channelMap = {};
    for (var i = 0; i < CHANNELS.length; i++) channelMap[CHANNELS[i].id] = CHANNELS[i];

    function embedUrl(aid, cid, bvid, epId, seasonId) {
        var q = [];
        if (aid) q.push('aid=' + encodeURIComponent(aid));
        if (cid) q.push('cid=' + encodeURIComponent(cid));
        if (bvid) q.push('bvid=' + encodeURIComponent(bvid));
        // B 站 embed 播放页只识别 episodeId / seasonId；ep_id 会被忽略，导致 PGC 请求走错 playurl 接口
        if (epId) q.push('episodeId=' + encodeURIComponent(epId));
        if (seasonId) q.push('seasonId=' + encodeURIComponent(seasonId));
        return 'https://www.bilibili.com/blackboard/html5mobileplayer.html?' + q.join('&');
    }

    function fetchChannel(ctx) {
        var channel = channelMap[ctx.channelId] || CHANNELS[0];
        var url = 'https://api.bilibili.com/pgc/season/index/result?season_type=' + channel.seasonType +
            '&page=' + ctx.page + '&pagesize=' + PAGE_SIZE + '&type=1';
        return TV.fetchJson(url, { referer: 'https://www.bilibili.com/' }).then(function (d) {
            var data = (d && d.data) || {};
            var list = data.list || [];
            var items = [];
            for (var i = 0; i < list.length; i++) {
                var it = list[i] || {};
                if (!it.title) continue;
                items.push({
                    id: String(it.season_id || it.title),
                    title: TV.stripHtml(it.title),
                    image: TV.toHttps(it.cover),
                    badge: it.index_show || it.badge || '',
                    sub: it.subTitle || (it.score ? '评分 ' + it.score : ''),
                    kind: 'series',
                    videoCount: 0,
                    raw: {
                        seasonId: it.season_id,
                        title: TV.stripHtml(it.title),
                        link: it.link
                    }
                });
            }
            var hasNext = !!data.has_next || (data.numPages && ctx.page < data.numPages) ||
                (data.total && ctx.page * PAGE_SIZE < data.total);
            return {
                items: items.slice(0, PAGE_SIZE),
                hasNext: !!hasNext,
                totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0))
            };
        });
    }

    function fetchSearch(ctx) {
        var url = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' +
            encodeURIComponent(ctx.keyword) + '&page=' + ctx.page + '&page_size=' + PAGE_SIZE;
        return TV.fetchJson(url, { referer: 'https://www.bilibili.com/' }).then(function (d) {
            if (d && d.code !== 0) throw new Error('search error');
            var data = (d && d.data) || {};
            var list = data.result || [];
            if (!Array.isArray(list)) list = [];
            var items = [];
            for (var i = 0; i < list.length; i++) {
                var it = list[i] || {};
                if (!it.bvid && !it.aid) continue;
                items.push({
                    id: it.bvid || String(it.aid),
                    title: TV.stripHtml(it.title),
                    image: TV.toHttps(it.pic),
                    badge: it.duration || '',
                    sub: it.author || '',
                    kind: 'ugc',
                    raw: { bvid: it.bvid, aid: it.aid }
                });
            }
            var total = Number(data.numResults || data.num_results || 0);
            var hasNext = total ? ctx.page * PAGE_SIZE < total : list.length >= PAGE_SIZE;
            var totalPages = total ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : Math.max(1, ctx.page + (hasNext ? 1 : 0));
            return { items: items.slice(0, PAGE_SIZE), hasNext: hasNext, totalPages: totalPages };
        });
    }

    function loadEpisodes(item) {
        var seasonId = item.raw && item.raw.seasonId;
        if (!seasonId) return Promise.resolve({ fallbackPlayUrl: item.raw && item.raw.link || 'https://www.bilibili.com/' });
        var url = 'https://api.bilibili.com/pgc/view/web/season?season_id=' + encodeURIComponent(seasonId);
        return TV.fetchJson(url, { referer: 'https://www.bilibili.com/' }).then(function (d) {
            var result = (d && d.result) || {};
            var list = result.episodes || [];
            var eps = [];
            for (var i = 0; i < list.length; i++) {
                var ep = list[i] || {};
                var epId = ep.ep_id || ep.id;
                if (!epId) continue;
                var playUrl = embedUrl(ep.aid, ep.cid, ep.bvid, epId, result.season_id || seasonId);
                eps.push({
                    title: ep.title || ('第 ' + (i + 1) + ' 话'),
                    sub: ep.long_title || ep.show_title || '',
                    playUrl: playUrl
                });
            }
            if (eps.length === 1) {
                return { directPlayUrl: eps[0].playUrl };
            }
            return {
                episodes: eps,
                fallbackPlayUrl: result.link || item.raw.link || 'https://www.bilibili.com/'
            };
        });
    }

    function onItemClick(item, api) {
        if (item.kind === 'series') {
            api.openEpisodes(item);
            return false;
        }
        if (item.kind === 'ugc' && item.raw && item.raw.bvid) {
            var bvid = item.raw.bvid;
            var aid = item.raw.aid;
            var fallback = 'https://www.bilibili.com/video/' + encodeURIComponent(bvid);
            return TV.fetchJson('https://api.bilibili.com/x/player/pagelist?bvid=' + encodeURIComponent(bvid), {
                referer: 'https://www.bilibili.com/'
            }).then(function (d) {
                var pages = (d && d.data) || [];
                var page = pages[0] || {};
                if (page.cid) return embedUrl(aid || page.aid, page.cid, bvid);
                return fallback;
            }, function () {
                return fallback;
            });
        }
        return item.playUrl || 'https://www.bilibili.com/';
    }

    TV.createPage({
        brand: '哔哩哔哩',
        logoText: 'BILI',
        channels: CHANNELS,
        search: true,
        pageSize: PAGE_SIZE,
        fetchList: function (ctx) {
            if (ctx.mode === 'search') return fetchSearch(ctx);
            return fetchChannel(ctx);
        },
        loadEpisodes: loadEpisodes,
        onItemClick: onItemClick
    });
})();
