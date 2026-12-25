(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var CHANNELS = [
        { id: 'webmovie', label: '电影' },
        { id: 'webtv', label: '电视剧' },
        { id: 'webvariety', label: '综艺' },
        { id: 'webcomic', label: '动漫' },
        { id: 'webdocumentary', label: '纪录片' }
    ];
    var channelCache = {};
    var channelLoading = {};

    function pickText() {
        for (var i = 0; i < arguments.length; i++) {
            var v = arguments[i];
            if (typeof v === 'string' && v.trim()) return v.trim();
            if (typeof v === 'number' && v) return String(v);
        }
        return '';
    }

    function encodeId(v) {
        return encodeURIComponent(v).replace(/%3D/g, '=');
    }

    function playUrlOf(videoId) {
        return 'https://v.youku.com/v_show/id_' + encodeId(videoId) + '.html';
    }

    function normalizeUrl(u) {
        u = pickText(u);
        if (!u) return '';
        if (u.indexOf('//') === 0) return 'https:' + u;
        return u;
    }

    function extractVideoId(url) {
        if (!url) return '';
        var m = /\/id_([^/?#]+)\.html/.exec(url);
        return m ? m[1] : '';
    }

    function normalizeChannelItem(item) {
        if (!item || typeof item !== 'object') return null;
        var title = pickText(item.title, item.subTitle, item.name);
        if (!title) return null;
        var action = item.action || {};
        var showId = pickText(action.value, item.showId, item.videoId);
        if (!showId) return null;
        var image = pickText(item.img, item.image, item.pic, item.cover,
            item.posterDTO && (item.posterDTO.vThumbUrl || item.posterDTO.vImageUrl));
        var badge = pickText(item.summary, item.cornerText, item.tag);
        var sub = pickText(item.subtitle, item.desc, item.description);
        return {
            id: showId + '|' + title,
            title: title,
            image: TV.toHttps(image),
            badge: badge,
            sub: sub,
            kind: 'series',
            raw: { showId: showId, title: title }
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
        var modules = (data && data.data && data.data.moduleList) || data.moduleList || [];
        for (var i = 0; i < modules.length; i++) {
            var mod = modules[i] || {};
            var comps = mod.components || [];
            for (var j = 0; j < comps.length; j++) {
                var comp = comps[j] || {};
                if (comp.itemMap) {
                    var vals = Array.isArray(comp.itemMap) ? comp.itemMap : Object.keys(comp.itemMap).map(function (k) {
                        return comp.itemMap[k];
                    });
                    for (var k = 0; k < vals.length; k++) add(vals[k]);
                }
                if (Array.isArray(comp.itemList)) {
                    for (var m = 0; m < comp.itemList.length; m++) add(comp.itemList[m]);
                }
            }
        }
        return out;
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
        var url = 'https://m.youku.com/channel/' + encodeURIComponent(channelId);
        channelLoading[channelId] = TV.fetchText(url, {
            mobile: true,
            referer: 'https://m.youku.com/'
        }).then(function (html) {
            var data = TV.extractJsObject(html, 'window.__INITIAL_DATA__');
            if (!data) throw new Error('youku channel parse failed');
            var items = collectChannelItems(data || {});
            channelCache[channelId] = items;
            delete channelLoading[channelId];
        }, function (err) {
            delete channelLoading[channelId];
            throw err;
        });
        return channelLoading[channelId].then(function () {
            return sliceChannel(channelId, ctx.page);
        });
    }

    function sliceChannel(channelId, page) {
        var all = channelCache[channelId] || [];
        var start = (page - 1) * PAGE_SIZE;
        var items = all.slice(start, start + PAGE_SIZE);
        var hasNext = start + PAGE_SIZE < all.length;
        var totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
        return { items: items, hasNext: hasNext, totalPages: totalPages };
    }

    function normalizeSearchData(data) {
        var out = [];
        var seen = {};
        function add(item) {
            if (!item || !item.id || seen[item.id]) return;
            seen[item.id] = true;
            out.push(item);
        }
        var list = (data && data.pageComponentList) || [];
        for (var i = 0; i < list.length; i++) {
            var comp = list[i] || {};
            var cd = comp.commonData;
            if (cd && cd.showId) {
                var track = cd.action && cd.action.report && cd.action.report.trackInfo;
                var titleDTO = cd.titleDTO || {};
                var title = pickText(track && track.object_title, titleDTO.displayName, cd.title, cd.name);
                var poster = cd.posterDTO || {};
                var image = pickText(poster.vThumbUrl, poster.vImageUrl, poster.url, cd.img);
                var episodeTotal = Number(cd.episodeTotal || 0);
                var badge = episodeTotal > 1 ? episodeTotal + '集' : pickText(cd.feature);
                var leftAction = cd.leftButtonDTO && cd.leftButtonDTO.action;
                var leftUrl = normalizeUrl(leftAction && leftAction.value);
                var videoId = extractVideoId(leftUrl);
                var showId = pickText(cd.realShowId, cd.showId);
                var isSeries = episodeTotal > 1 || (!videoId && !!showId);
                var item = {
                    id: 'show:' + showId + ':' + title,
                    title: title,
                    image: TV.toHttps(image),
                    badge: badge,
                    sub: pickText(cd.feature, cd.year),
                    kind: isSeries ? 'series' : 'single',
                    raw: { showId: showId, videoId: videoId, title: title }
                };
                if (isSeries) {
                    item.videoCount = episodeTotal > 1 ? episodeTotal : 0;
                } else {
                    item.playUrl = leftUrl || playUrlOf(videoId || showId);
                }
                add(item);
            }
            var cm = comp.componentMap || {};
            for (var key in cm) {
                if (!Object.prototype.hasOwnProperty.call(cm, key)) continue;
                var group = cm[key] || {};
                var items = group.data || [];
                if (!Array.isArray(items)) continue;
                for (var j = 0; j < items.length; j++) {
                    var it = items[j] || {};
                    var videoId = pickText(it.videoId, it.videoID, it.vid);
                    if (!videoId) continue;
                    var titleDTO = it.titleDTO || {};
                    var title = pickText(titleDTO.displayName, titleDTO.title && titleDTO.title.displayName,
                        it.title, it.videoTitle);
                    if (!title) continue;
                    var shot = it.screenShotDTO || {};
                    var image = pickText(shot.url, shot.img, shot.vThumbUrl, it.img, it.cover);
                    add({
                        id: 'video:' + videoId,
                        title: title,
                        image: TV.toHttps(image),
                        badge: pickText(it.duration, it.publishTime, it.publishTimeText),
                        sub: pickText(it.userName, it.user && it.user.userName, it.source),
                        kind: 'single',
                        playUrl: playUrlOf(videoId),
                        raw: { videoId: videoId, title: title }
                    });
                }
            }
        }
        return out;
    }

    function fetchSearch(ctx) {
        var url = 'https://search.youku.com/search_video?keyword=' + encodeURIComponent(ctx.keyword) +
            '&page=' + ctx.page;
        return TV.fetchText(url, {
            mobile: true,
            referer: 'https://search.youku.com/'
        }).then(function (html) {
            var data = TV.extractJsObject(html, 'window.__INITIAL_DATA__');
            if (!data || !Array.isArray(data.pageComponentList)) {
                throw new Error('youku search parse failed');
            }
            var all = normalizeSearchData(data);
            var items = all.slice(0, PAGE_SIZE);
            var hasNext = all.length >= PAGE_SIZE;
            return {
                items: items,
                hasNext: hasNext,
                totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0))
            };
        });
    }

    function parseMobileEpisodes(data) {
        var comps = (data && data.componentList) || [];
        var epComp = null;
        for (var i = 0; i < comps.length; i++) {
            var c = comps[i] || {};
            if (c.componentName === '播放页选集' || /anthology/i.test(c.componentId || '')) {
                epComp = c;
                break;
            }
        }
        var eps = [];
        if (epComp) {
            var nodes = epComp.dataNode || [];
            for (var j = 0; j < nodes.length; j++) {
                var node = nodes[j] || {};
                var nd = node.data || node;
                var videoId = pickText(nd.action && nd.action.value, nd.videoId, nd.vid);
                if (!videoId) continue;
                var title = pickText(nd.title, nd.name) || ('第 ' + (j + 1) + ' 集');
                eps.push({
                    title: title,
                    sub: pickText(nd.stage, nd.subTitle),
                    playUrl: playUrlOf(videoId)
                });
            }
        }
        return eps;
    }

    function parseDesktopEpisodes(data) {
        var modules = (data && data.moduleList) || [];
        for (var i = 0; i < modules.length; i++) {
            var comps = (modules[i] && modules[i].components) || [];
            for (var j = 0; j < comps.length; j++) {
                var c = comps[j] || {};
                var isAnthology = /选集|anthology/i.test(c.typeName || '') ||
                    /选集|anthology/i.test(c.componentName || '') ||
                    /选集/.test(c.title || '');
                if (!isAnthology || !Array.isArray(c.itemList)) continue;
                var eps = [];
                for (var k = 0; k < c.itemList.length; k++) {
                    var it = c.itemList[k] || {};
                    var videoId = pickText(it.action_value, it.action && it.action.value, it.videoId);
                    if (!videoId) continue;
                    var title = pickText(it.title, it.name) || ('第 ' + (eps.length + 1) + ' 集');
                    eps.push({
                        title: title,
                        sub: pickText(it.videoType, it.stage != null ? String(it.stage) : ''),
                        playUrl: playUrlOf(videoId)
                    });
                }
                if (eps.length) return eps;
            }
        }
        return [];
    }

    function parseEpisodes(data) {
        var eps = parseMobileEpisodes(data);
        if (eps.length) return eps;
        return parseDesktopEpisodes(data);
    }

    function fetchEpisodesFrom(url, opts) {
        return TV.fetchText(url, opts).then(function (html) {
            var data = TV.extractJsObject(html, 'window.__INITIAL_DATA__');
            if (!data) return [];
            return parseEpisodes(data);
        }, function () {
            return [];
        });
    }

    function loadEpisodes(item) {
        var raw = item.raw || {};
        var videoId = pickText(raw.videoId);
        var showId = pickText(raw.showId);
        var attempts = [];
        if (videoId) {
            attempts.push(fetchEpisodesFrom('https://v.youku.com/v_show/id_' + encodeId(videoId) + '.html', {
                referer: 'https://v.youku.com/'
            }));
            attempts.push(fetchEpisodesFrom('https://m.youku.com/v_show/id_' + encodeId(videoId) + '.html', {
                mobile: true,
                referer: 'https://m.youku.com/'
            }));
        }
        if (showId && showId.indexOf('efbfbd') < 0) {
            attempts.push(fetchEpisodesFrom('https://www.youku.com/show_page/id_' + encodeId(showId) + '.html', {
                referer: 'https://www.youku.com/'
            }));
            attempts.push(fetchEpisodesFrom('https://m.youku.com/v_show/id_' + encodeId(showId) + '.html', {
                mobile: true,
                referer: 'https://m.youku.com/'
            }));
        }
        if (!attempts.length) {
            return Promise.resolve({ fallbackPlayUrl: item.playUrl || '' });
        }
        function next(i) {
            if (i >= attempts.length) {
                if (item.playUrl) return { fallbackPlayUrl: item.playUrl };
                throw new Error('youku episodes failed');
            }
            return attempts[i].then(function (eps) {
                if (!eps || !eps.length) return next(i + 1);
                if (eps.length === 1) return { directPlayUrl: eps[0].playUrl };
                return { episodes: eps, fallbackPlayUrl: eps[0].playUrl };
            });
        }
        return Promise.resolve().then(function () {
            return next(0);
        });
    }

    TV.createPage({
        brand: '优酷',
        logoText: 'YOUKU',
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
