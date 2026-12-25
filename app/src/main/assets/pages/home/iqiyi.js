// 爱奇艺 TV 简化页：数据与接口均来自爱奇艺网页端自身，页面结构与操作针对遥控器重排。
(function () {
    'use strict';

    var PAGE_SIZE = 10;
    var EP_PAGE_SIZE = 30;
    var REQUEST_TIMEOUT_MS = 15000;

    var CHANNELS = [
        { id: 0, label: '推荐' },
        { id: 1, label: '电影' },
        { id: 2, label: '电视剧' },
        { id: 3, label: '综艺' },
        { id: 4, label: '动漫' },
        { id: 15, label: '少儿' }
    ];

    var RECOMMEND_API = 'https://pcw-api.iqiyi.com/search/recommend/list';
    var SEARCH_API = 'https://search.video.iqiyi.com/o';
    var EPISODES_API = 'https://pcw-api.iqiyi.com/albums/album/avlistinfo';

    var state = {
        mode: 'channel', // channel | search
        channelId: CHANNELS[0].id,
        keyword: '',
        page: 1,
        hasNext: false,
        totalPages: 1,
        loadToken: 0,
        items: [],
        episodes: null // { albumId, albumTitle, fallbackPlayUrl, page, totalPages, loadToken }
    };

    var overlayPushed = false;

    var el = {
        tabs: document.getElementById('tabs'),
        grid: document.getElementById('grid'),
        searchInput: document.getElementById('search-input'),
        searchBtn: document.getElementById('search-btn'),
        prevBtn: document.getElementById('prev-btn'),
        nextBtn: document.getElementById('next-btn'),
        pageInfo: document.getElementById('page-info'),
        status: document.getElementById('status'),
        statusText: document.getElementById('status-text'),
        statusRetry: document.getElementById('status-retry'),
        overlay: document.getElementById('episode-overlay'),
        epBack: document.getElementById('ep-back'),
        epTitle: document.getElementById('ep-title'),
        epSub: document.getElementById('ep-sub'),
        epPrev: document.getElementById('ep-prev'),
        epNext: document.getElementById('ep-next'),
        epPageInfo: document.getElementById('ep-page-info'),
        epGrid: document.getElementById('ep-grid')
    };

    function toHttps(url) {
        if (!url) return '';
        url = String(url);
        if (url.indexOf('//') === 0) return 'https:' + url;
        if (url.indexOf('http://') === 0) return 'https://' + url.slice(7);
        return url;
    }

    function isWatchUrl(url) {
        return /\/v_[^\/?#]+\.html/i.test(url || '');
    }

    function showStatus(text, isError, withRetry) {
        el.statusText.textContent = text;
        el.status.classList.toggle('error', !!isError);
        el.status.classList.toggle('no-retry', !withRetry);
        el.status.classList.add('visible');
    }

    function hideStatus() {
        el.status.classList.remove('visible', 'error', 'no-retry');
    }

    function fetchJson(url) {
        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = controller ? setTimeout(function () {
            try { controller.abort(); } catch (e) {}
        }, REQUEST_TIMEOUT_MS) : null;
        function cleanup() {
            if (timer) clearTimeout(timer);
        }
        var options = {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            cache: 'no-store'
        };
        if (controller) options.signal = controller.signal;
        return fetch(url, options).then(function (resp) {
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            return resp.json();
        }).then(function (data) {
            cleanup();
            return data;
        }, function (err) {
            cleanup();
            throw err;
        });
    }

    function renderTabs() {
        el.tabs.textContent = '';
        for (var i = 0; i < CHANNELS.length; i++) {
            (function (channel) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tab' + (state.mode === 'channel' && state.channelId === channel.id ? ' active' : '');
                btn.textContent = channel.label;
                btn.addEventListener('click', function () {
                    if (state.mode === 'channel' && state.channelId === channel.id && state.page === 1) return;
                    state.mode = 'channel';
                    state.keyword = '';
                    state.channelId = channel.id;
                    state.page = 1;
                    el.searchInput.value = '';
                    loadList();
                });
                el.tabs.appendChild(btn);
            })(CHANNELS[i]);
        }
    }

    function normalizeRecommend(item) {
        var title = item.title || item.name || '';
        var count = Number(item.videoCount) || 0;
        var score = Number(item.score) || 0;
        var badge = '';
        if (score > 0) badge = score.toFixed(1);
        else if (count > 1) badge = count + '集';
        var categories = item.categories && item.categories.join ? item.categories.join(' / ') : '';
        return {
            albumId: item.albumId,
            title: title,
            image: toHttps(item.imageUrl),
            badge: badge,
            sub: item.focus || categories || '',
            videoCount: count,
            playUrl: toHttps(item.playUrl)
        };
    }

    function normalizeSearch(doc) {
        var info = doc && doc.albumDocInfo;
        if (!info || !info.albumId) return null;
        var count = Number(info.itemTotalNumber) || 0;
        var score = Number(info.score) || 0;
        var badge = '';
        if (score > 0) badge = score.toFixed(1);
        else if (count > 1) badge = count + '集';
        var fallbackPlayUrl = '';
        var videos = info.videoinfos || [];
        if (isWatchUrl(info.albumLink)) fallbackPlayUrl = toHttps(info.albumLink);
        else if (videos.length && videos[0] && isWatchUrl(videos[0].itemLink)) fallbackPlayUrl = toHttps(videos[0].itemLink);
        return {
            albumId: info.albumId,
            title: info.albumTitle || '',
            image: toHttps(info.albumImg || info.albumVImage),
            badge: badge,
            sub: info.tvFocus || info.channel || '',
            videoCount: count,
            playUrl: fallbackPlayUrl
        };
    }

    function makeCard(item) {
        var card = document.createElement('button');
        card.type = 'button';
        card.className = 'card';
        card.title = item.sub ? item.title + ' - ' + item.sub : item.title;

        var poster = document.createElement('div');
        poster.className = 'poster';

        var img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        if (item.image) {
            img.src = item.image;
        } else {
            poster.className = 'poster no-image';
        }
        img.addEventListener('error', function () {
            poster.className = 'poster no-image';
        });
        poster.appendChild(img);

        var fallback = document.createElement('div');
        fallback.className = 'poster-fallback';
        var fbLogo = document.createElement('div');
        fbLogo.className = 'fb-logo';
        fbLogo.textContent = 'iQIYI';
        var fbTitle = document.createElement('div');
        fbTitle.className = 'fb-title';
        fbTitle.textContent = item.title;
        fallback.appendChild(fbLogo);
        fallback.appendChild(fbTitle);
        poster.appendChild(fallback);

        var shade = document.createElement('div');
        shade.className = 'poster-shade';
        poster.appendChild(shade);

        if (item.badge) {
            var badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = item.badge;
            poster.appendChild(badge);
        }

        var meta = document.createElement('div');
        meta.className = 'card-meta';
        var title = document.createElement('div');
        title.className = 'card-title';
        title.textContent = item.title;
        meta.appendChild(title);
        if (item.sub) {
            var sub = document.createElement('div');
            sub.className = 'card-sub';
            sub.textContent = item.sub;
            meta.appendChild(sub);
        }
        poster.appendChild(meta);

        card.appendChild(poster);
        card.addEventListener('click', function () {
            openItem(item);
        });
        return card;
    }

    function renderSkeletonGrid() {
        el.grid.textContent = '';
        for (var i = 0; i < PAGE_SIZE; i++) {
            var card = document.createElement('div');
            card.className = 'card is-skeleton';
            var poster = document.createElement('div');
            poster.className = 'poster sk-poster';
            card.appendChild(poster);
            el.grid.appendChild(card);
        }
    }

    function renderGrid() {
        el.grid.textContent = '';
        var list = state.items.slice(0, PAGE_SIZE);
        for (var i = 0; i < list.length; i++) {
            el.grid.appendChild(makeCard(list[i]));
        }
        for (var j = list.length; j < PAGE_SIZE; j++) {
            var ph = document.createElement('div');
            ph.className = 'card card-placeholder';
            el.grid.appendChild(ph);
        }
    }

    function updatePager() {
        el.prevBtn.disabled = state.page <= 1;
        if (state.mode === 'search') {
            el.nextBtn.disabled = state.page >= state.totalPages;
            el.pageInfo.textContent = '搜索“' + state.keyword + '” · 第 ' + state.page + ' / ' + state.totalPages + ' 页';
        } else {
            el.nextBtn.disabled = !state.hasNext;
            el.pageInfo.textContent = '第 ' + state.page + ' 页';
        }
    }

    function buildListUrl() {
        if (state.mode === 'search') {
            return SEARCH_API + '?if=html5&key=' + encodeURIComponent(state.keyword) +
                '&pageNum=' + state.page + '&pageSize=' + PAGE_SIZE;
        }
        return RECOMMEND_API + '?channel_id=' + state.channelId +
            '&data_type=1&mode=11&page_id=' + state.page + '&ret_num=' + PAGE_SIZE;
    }

    function loadList() {
        renderTabs();
        var token = ++state.loadToken;
        hideStatus();
        renderSkeletonGrid();
        el.prevBtn.disabled = true;
        el.nextBtn.disabled = true;
        fetchJson(buildListUrl()).then(function (data) {
            if (token !== state.loadToken) return;
            var items = [];
            if (state.mode === 'search') {
                var docs = (data && data.data && data.data.docinfos) || [];
                for (var i = 0; i < docs.length; i++) {
                    var searchItem = normalizeSearch(docs[i]);
                    if (searchItem) items.push(searchItem);
                }
                var total = Number(data && data.data && data.data.result_num) || 0;
                state.totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
                state.hasNext = state.page < state.totalPages;
            } else {
                var raw = (data && data.data && data.data.list) || [];
                for (var j = 0; j < raw.length; j++) {
                    if (raw[j]) items.push(normalizeRecommend(raw[j]));
                }
                state.hasNext = !!(data && data.data && Number(data.data.has_next));
                state.totalPages = Math.max(1, state.page);
            }
            state.items = items;
            renderGrid();
            updatePager();
            if (!items.length) {
                showStatus('没有找到相关内容', false, false);
            }
        }, function () {
            if (token !== state.loadToken) return;
            el.grid.textContent = '';
            updatePager();
            showStatus('加载失败，请检查网络后重试', true, true);
        });
    }

    function doSearch() {
        var keyword = el.searchInput.value.trim();
        if (!keyword) {
            el.searchInput.focus();
            return;
        }
        state.mode = 'search';
        state.keyword = keyword;
        state.page = 1;
        loadList();
    }

    function normalizeEpisode(ep, index) {
        var name = ep.name || ep.shortTitle || ('第' + (ep.order || index + 1) + '集');
        return {
            title: name,
            playUrl: toHttps(ep.playUrl),
            order: ep.order || index + 1
        };
    }

    function episodeLabel(title, order, albumTitle) {
        if (albumTitle && title.indexOf(albumTitle) === 0) {
            var rest = title.slice(albumTitle.length).trim();
            if (rest) return rest;
        }
        return title || ('第' + order + '集');
    }

    function renderEpisodeSkeleton() {
        el.epGrid.textContent = '';
        for (var i = 0; i < EP_PAGE_SIZE; i++) {
            var cell = document.createElement('div');
            cell.className = 'ep-btn is-skeleton';
            el.epGrid.appendChild(cell);
        }
    }

    function renderEpisodes(episodes, albumTitle) {
        el.epGrid.textContent = '';
        if (!episodes.length) {
            var empty = document.createElement('div');
            empty.className = 'ep-empty';
            empty.textContent = '暂无可播放剧集';
            el.epGrid.appendChild(empty);
            return;
        }
        for (var i = 0; i < episodes.length; i++) {
            (function (ep) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ep-btn';
                var label = episodeLabel(ep.title, ep.order, albumTitle);
                btn.textContent = label;
                btn.title = ep.title;
                btn.addEventListener('click', function () {
                    play(ep.playUrl);
                });
                el.epGrid.appendChild(btn);
            })(episodes[i]);
        }
    }

    function updateEpisodePager() {
        var eps = state.episodes;
        if (!eps) return;
        el.epPrev.disabled = eps.page <= 1;
        el.epNext.disabled = eps.page >= eps.totalPages;
        el.epPageInfo.textContent = eps.totalPages > 1 ? '第 ' + eps.page + ' / ' + eps.totalPages + ' 页' : '';
    }

    function loadEpisodes() {
        var eps = state.episodes;
        if (!eps) return;
        var token = eps.loadToken = (eps.loadToken || 0) + 1;
        updateEpisodePager();
        renderEpisodeSkeleton();
        var url = EPISODES_API + '?aid=' + encodeURIComponent(eps.albumId) +
            '&page=' + eps.page + '&size=' + EP_PAGE_SIZE + '&callback=';
        fetchJson(url).then(function (data) {
            if (state.episodes !== eps || token !== eps.loadToken) return;
            var dataObj = (data && data.data) || {};
            var raw = dataObj.epsodelist || [];
            var episodes = [];
            for (var i = 0; i < raw.length; i++) {
                var ep = normalizeEpisode(raw[i], i);
                if (ep.playUrl) episodes.push(ep);
            }
            if (episodes.length === 1 && eps.page <= 1 && (Number(dataObj.total) || episodes.length) <= 1) {
                // 单片电影只有一集：直接进入播放页
                play(episodes[0].playUrl);
                return;
            }
            if (!episodes.length) {
                if (eps.fallbackPlayUrl && eps.page <= 1) {
                    play(eps.fallbackPlayUrl);
                    return;
                }
                renderEpisodes([], eps.albumTitle);
                return;
            }
            var total = Number(dataObj.total) || episodes.length;
            var totalPages = Number(dataObj.page) || Math.max(1, Math.ceil(total / EP_PAGE_SIZE));
            eps.totalPages = Math.max(1, totalPages);
            renderEpisodes(episodes, eps.albumTitle);
            updateEpisodePager();
        }, function () {
            if (state.episodes !== eps || token !== eps.loadToken) return;
            if (eps.fallbackPlayUrl) {
                play(eps.fallbackPlayUrl);
                return;
            }
            el.epGrid.textContent = '';
            var err = document.createElement('div');
            err.className = 'ep-empty';
            err.textContent = '剧集加载失败，请返回后重试';
            el.epGrid.appendChild(err);
        });
    }

    function openItem(item) {
        // 电影 / 单集内容直接进入播放页，避免请求不支持的合集接口
        if (item.videoCount <= 1 && item.playUrl && isWatchUrl(item.playUrl)) {
            play(item.playUrl);
            return;
        }
        openEpisodes(item);
    }

    function openEpisodes(item) {
        state.episodes = {
            albumId: item.albumId,
            albumTitle: item.title,
            fallbackPlayUrl: item.playUrl || '',
            page: 1,
            totalPages: 1,
            loadToken: 0
        };
        el.epTitle.textContent = item.title;
        var subParts = [];
        if (item.videoCount > 1) subParts.push('共 ' + item.videoCount + ' 集');
        if (item.sub) subParts.push(item.sub);
        el.epSub.textContent = subParts.join(' · ');
        el.overlay.classList.remove('hidden');
        document.body.classList.add('overlay-open');
        if (!overlayPushed) {
            try {
                history.pushState({ tvbroIqiyiEpisodes: true }, '', location.href);
                overlayPushed = true;
            } catch (e) {}
        }
        loadEpisodes();
    }

    function closeEpisodes(fromHistory) {
        var eps = state.episodes;
        if (eps) eps.loadToken = (eps.loadToken || 0) + 1;
        state.episodes = null;
        el.overlay.classList.add('hidden');
        document.body.classList.remove('overlay-open');
        el.epGrid.textContent = '';
        if (!fromHistory && overlayPushed) {
            overlayPushed = false;
            try {
                history.back();
            } catch (e) {}
        } else if (fromHistory) {
            overlayPushed = false;
        }
    }

    function play(url) {
        if (!url) return;
        overlayPushed = false;
        location.href = url;
    }

    function bindEvents() {
        el.searchBtn.addEventListener('click', doSearch);
        el.searchInput.addEventListener('keydown', function (e) {
            var key = e.key || '';
            if (key === 'Enter' || e.keyCode === 13) {
                e.preventDefault();
                doSearch();
            }
        });
        el.prevBtn.addEventListener('click', function () {
            if (state.page <= 1) return;
            state.page -= 1;
            loadList();
        });
        el.nextBtn.addEventListener('click', function () {
            if (!state.hasNext) return;
            state.page += 1;
            loadList();
        });
        el.statusRetry.addEventListener('click', function () {
            hideStatus();
            if (state.episodes) {
                loadEpisodes();
            } else {
                loadList();
            }
        });
        el.epBack.addEventListener('click', function () {
            closeEpisodes(false);
        });
        el.epPrev.addEventListener('click', function () {
            var eps = state.episodes;
            if (!eps || eps.page <= 1) return;
            eps.page -= 1;
            loadEpisodes();
        });
        el.epNext.addEventListener('click', function () {
            var eps = state.episodes;
            if (!eps || eps.page >= eps.totalPages) return;
            eps.page += 1;
            loadEpisodes();
        });
        window.addEventListener('popstate', function () {
            if (!el.overlay.classList.contains('hidden')) {
                closeEpisodes(true);
            }
        });
    }

    bindEvents();
    renderTabs();
    loadList();
})();
