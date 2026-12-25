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
            var p = card.params || {};
            var title = pickText(p.title, p.mz_title, p.card_name, p.title_pc, p.stitle_pc);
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
                var playUrl = cid
                    ? 'https://m.v.qq.com/x/m/play?cid=' + encodeURIComponent(cid) + '&vid=' + encodeURIComponent(vid)
                    : 'https://m.v.qq.com/x/m/play?vid=' + encodeURIComponent(vid);
                items.push({
                    id: vid,
                    title: title,
                    image: image,
                    badge: badge,
                    sub: sub,
                    kind: 'single',
                    playUrl: playUrl,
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

    function loadEpisodes(item) {
        var cid = item.raw && item.raw.cid;
        if (!cid) return Promise.resolve({ fallbackPlayUrl: item.playUrl || '' });
        var url = 'https://node.video.qq.com/x/api/float_vinfo2?cid=' + encodeURIComponent(cid);
        return TV.fetchJson(url, { referer: 'https://v.qq.com/' }).then(function (d) {
            var c = (d && d.c) || {};
            var vids = c.video_ids || [];
            var eps = [];
            for (var i = 0; i < vids.length; i++) {
                var vid = vids[i];
                if (!vid) continue;
                eps.push({
                    title: '第 ' + (i + 1) + ' 集',
                    sub: item.title || '',
                    playUrl: 'https://m.v.qq.com/x/m/play?cid=' + encodeURIComponent(cid) + '&vid=' + encodeURIComponent(vid)
                });
            }
            if (eps.length === 1) {
                return { directPlayUrl: eps[0].playUrl };
            }
            return { episodes: eps, fallbackPlayUrl: 'https://v.qq.com/x/cover/' + encodeURIComponent(cid) + '.html' };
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
        loadEpisodes: loadEpisodes
    });
})();
