(function () {
    'use strict';
    var TV = window.TV;
    var PAGE_SIZE = 10;
    var CHANNELS = [
        { id: 'movie:热门', label: '电影热门', type: 'movie', tag: '热门' },
        { id: 'movie:豆瓣高分', label: '电影高分', type: 'movie', tag: '豆瓣高分' },
        { id: 'movie:最新', label: '电影最新', type: 'movie', tag: '最新' },
        { id: 'tv:热门', label: '剧集热门', type: 'tv', tag: '热门' },
        { id: 'tv:国产剧', label: '国产剧', type: 'tv', tag: '国产剧' },
        { id: 'tv:欧美剧', label: '欧美剧', type: 'tv', tag: '欧美剧' },
        { id: 'tv:韩剧', label: '韩剧', type: 'tv', tag: '韩剧' },
        { id: 'tv:日剧', label: '日剧', type: 'tv', tag: '日剧' }
    ];
    var channelMap = {};
    for (var i = 0; i < CHANNELS.length; i++) channelMap[CHANNELS[i].id] = CHANNELS[i];

    function normalizeSubject(s) {
        if (!s || !s.title) return null;
        var url = TV.toHttps(s.url || '');
        return {
            id: String(s.id || url),
            title: s.title,
            image: TV.toHttps(s.cover || ''),
            badge: s.rate ? '豆瓣 ' + s.rate : '',
            sub: s.is_new ? '新片' : '',
            kind: 'single',
            playUrl: url,
            raw: s
        };
    }

    function fetchChannel(ctx) {
        var channel = channelMap[ctx.channelId] || CHANNELS[0];
        var start = (ctx.page - 1) * PAGE_SIZE;
        var url = 'https://movie.douban.com/j/search_subjects?type=' + encodeURIComponent(channel.type) +
            '&tag=' + encodeURIComponent(channel.tag) + '&sort=recommend&page_limit=' + PAGE_SIZE +
            '&page_start=' + start;
        return TV.fetchJson(url, { referer: 'https://movie.douban.com/' }).then(function (d) {
            var subjects = (d && d.subjects) || [];
            var items = [];
            for (var i = 0; i < subjects.length; i++) {
                var item = normalizeSubject(subjects[i]);
                if (item) items.push(item);
            }
            var hasNext = subjects.length >= PAGE_SIZE;
            return {
                items: items,
                hasNext: hasNext,
                totalPages: Math.max(1, ctx.page + (hasNext ? 1 : 0))
            };
        });
    }

    function fetchSearch(ctx) {
        var url = 'https://movie.douban.com/j/subject_suggest?q=' + encodeURIComponent(ctx.keyword);
        return TV.fetchJson(url, { referer: 'https://movie.douban.com/' }).then(function (list) {
            if (!Array.isArray(list)) list = [];
            var items = [];
            for (var i = 0; i < list.length; i++) {
                var s = list[i] || {};
                if (!s.title || !s.url || String(s.url).indexOf('/subject/') < 0) continue;
                var title = s.title;
                if (s.sub_title && s.sub_title !== s.title) title += '（' + s.sub_title + '）';
                var typeLabel = s.type === 'movie' ? '电影' : (s.type === 'tv' ? '剧集' : (s.type || ''));
                items.push({
                    id: String(s.id || s.url),
                    title: title,
                    image: TV.toHttps(s.img || ''),
                    badge: s.year ? String(s.year) : '',
                    sub: typeLabel,
                    kind: 'single',
                    playUrl: TV.toHttps(s.url),
                    raw: s
                });
                if (items.length >= PAGE_SIZE) break;
            }
            return { items: items, hasNext: false, totalPages: 1 };
        });
    }

    TV.createPage({
        brand: '豆瓣电影',
        logoText: '豆瓣',
        channels: CHANNELS,
        search: true,
        pageSize: PAGE_SIZE,
        fetchList: function (ctx) {
            if (ctx.mode === 'search') return fetchSearch(ctx);
            return fetchChannel(ctx);
        }
    });
})();
