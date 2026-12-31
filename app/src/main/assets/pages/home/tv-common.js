// 首页 TV 简化页公共框架：数据请求代理、卡片/选集/分页交互、常用工具。
(function (global) {
    'use strict';

    var PAGE_SIZE_DEFAULT = 10;
    var EP_PAGE_SIZE = 30;
    var REQUEST_TIMEOUT_MS = 20000;

    function toHttps(url) {
        if (!url) return '';
        url = String(url).trim();
        if (url.indexOf('//') === 0) return 'https:' + url;
        if (url.indexOf('http://') === 0) return 'https://' + url.slice(7);
        return url;
    }

    function stripHtml(text) {
        if (text == null) return '';
        return String(text)
            .replace(/<[^>]*>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&nbsp;/g, ' ');
    }

    function pad2(n) {
        return n < 10 ? '0' + n : '' + n;
    }

    function buildApiUrl(target, opts) {
        opts = opts || {};
        var parts = ['u=' + encodeURIComponent(target)];
        if (opts.referer) parts.push('r=' + encodeURIComponent(opts.referer));
        if (opts.mobile) parts.push('ua=m');
        else if (opts.legacy) parts.push('ua=l');
        if (opts.body != null) parts.push('b=' + encodeURIComponent(opts.body));
        return 'api?' + parts.join('&');
    }

    function request(target, opts) {
        opts = opts || {};
        var url = buildApiUrl(target, opts);
        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = controller ? setTimeout(function () {
            try { controller.abort(); } catch (e) {}
        }, opts.timeout || REQUEST_TIMEOUT_MS) : null;
        function cleanup() {
            if (timer) clearTimeout(timer);
        }
        var fetchOpts = {
            method: 'GET',
            credentials: 'omit',
            cache: 'no-store'
        };
        if (controller) fetchOpts.signal = controller.signal;
        return fetch(url, fetchOpts).then(function (resp) {
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            if (opts.binary) return resp.arrayBuffer();
            return resp.text();
        }).then(function (data) {
            cleanup();
            return data;
        }, function (err) {
            cleanup();
            throw err;
        });
    }

    function fetchJson(target, opts) {
        return request(target, opts).then(function (text) {
            try {
                return JSON.parse(text);
            } catch (e) {
                throw new Error('数据解析失败');
            }
        });
    }

    function fetchText(target, opts) {
        return request(target, opts);
    }

    function fetchBinary(target, opts) {
        opts = opts || {};
        opts.binary = true;
        return request(target, opts);
    }

    // 从 HTML 中取出 `window.__INITIAL_DATA__ = {...}` 这类对象字面量并执行。
    function extractJsObject(text, marker) {
        if (!text) return null;
        var idx = text.indexOf(marker);
        if (idx < 0) return null;
        var start = text.indexOf('{', idx + marker.length);
        if (start < 0) return null;
        var depth = 0;
        var quote = '';
        var escaped = false;
        for (var i = start; i < text.length; i++) {
            var ch = text.charAt(i);
            if (quote) {
                if (escaped) { escaped = false; continue; }
                if (ch === '\\') { escaped = true; continue; }
                if (ch === quote) quote = '';
                continue;
            }
            if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
            if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) {
                    var code = text.slice(start, i + 1);
                    try {
                        return new Function('return (' + code + ');')();
                    } catch (e) {
                        return null;
                    }
                }
            }
        }
        return null;
    }

    // ---------- MD5（用于芒果 TV 搜索签名） ----------
    function md5(input) {
        function utf8Bytes(str) {
            var bytes = [];
            for (var i = 0; i < str.length; i++) {
                var c = str.charCodeAt(i);
                if (c < 0x80) bytes.push(c);
                else if (c < 0x800) {
                    bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
                } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
                    var c2 = str.charCodeAt(i + 1);
                    if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
                        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
                        i++;
                    } else {
                        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
                    }
                } else {
                    bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
                }
            }
            return bytes;
        }
        function RotateLeft(lValue, iShiftBits) {
            return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits));
        }
        function AddUnsigned(lX, lY) {
            var lX4, lY4, lX8, lY8, lResult;
            lX8 = (lX & 0x80000000);
            lY8 = (lY & 0x80000000);
            lX4 = (lX & 0x40000000);
            lY4 = (lY & 0x40000000);
            lResult = (lX & 0x3FFFFFFF) + (lY & 0x3FFFFFFF);
            if (lX4 & lY4) return (lResult ^ 0x80000000 ^ lX8 ^ lY8);
            if (lX4 | lY4) {
                if (lResult & 0x40000000) return (lResult ^ 0xC0000000 ^ lX8 ^ lY8);
                return (lResult ^ 0x40000000 ^ lX8 ^ lY8);
            }
            return (lResult ^ lX8 ^ lY8);
        }
        function F(x, y, z) { return (x & y) | ((~x) & z); }
        function G(x, y, z) { return (x & z) | (y & (~z)); }
        function H(x, y, z) { return (x ^ y ^ z); }
        function I(x, y, z) { return (y ^ (x | (~z))); }
        function FF(a, b, c, d, x, s, ac) {
            a = AddUnsigned(a, AddUnsigned(AddUnsigned(F(b, c, d), x), ac));
            return AddUnsigned(RotateLeft(a, s), b);
        }
        function GG(a, b, c, d, x, s, ac) {
            a = AddUnsigned(a, AddUnsigned(AddUnsigned(G(b, c, d), x), ac));
            return AddUnsigned(RotateLeft(a, s), b);
        }
        function HH(a, b, c, d, x, s, ac) {
            a = AddUnsigned(a, AddUnsigned(AddUnsigned(H(b, c, d), x), ac));
            return AddUnsigned(RotateLeft(a, s), b);
        }
        function II(a, b, c, d, x, s, ac) {
            a = AddUnsigned(a, AddUnsigned(AddUnsigned(I(b, c, d), x), ac));
            return AddUnsigned(RotateLeft(a, s), b);
        }
        function ConvertToWordArray(bytes) {
            var lWordCount;
            var lMessageLength = bytes.length;
            var lNumberOfWords_temp1 = lMessageLength + 8;
            var lNumberOfWords_temp2 = (lNumberOfWords_temp1 - (lNumberOfWords_temp1 % 64)) / 64;
            var lNumberOfWords = (lNumberOfWords_temp2 + 1) * 16;
            var lWordArray = Array(lNumberOfWords - 1);
            var lBytePosition = 0;
            var lByteCount = 0;
            while (lByteCount < lMessageLength) {
                lWordCount = (lByteCount - (lByteCount % 4)) / 4;
                lBytePosition = (lByteCount % 4) * 8;
                lWordArray[lWordCount] = (lWordArray[lWordCount] | (bytes[lByteCount] << lBytePosition));
                lByteCount++;
            }
            lWordCount = (lByteCount - (lByteCount % 4)) / 4;
            lBytePosition = (lByteCount % 4) * 8;
            lWordArray[lWordCount] = lWordArray[lWordCount] | (0x80 << lBytePosition);
            lWordArray[lNumberOfWords - 2] = lMessageLength << 3;
            lWordArray[lNumberOfWords - 1] = lMessageLength >>> 29;
            return lWordArray;
        }
        function WordToHex(lValue) {
            var WordToHexValue = '';
            var WordToHexValue_temp = '';
            var lByte;
            for (var lCount = 0; lCount <= 3; lCount++) {
                lByte = (lValue >>> (lCount * 8)) & 255;
                WordToHexValue_temp = '0' + lByte.toString(16);
                WordToHexValue = WordToHexValue + WordToHexValue_temp.substr(WordToHexValue_temp.length - 2, 2);
            }
            return WordToHexValue;
        }
        var bytes = utf8Bytes(String(input));
        var x = ConvertToWordArray(bytes);
        var a = 0x67452301;
        var b = 0xEFCDAB89;
        var c = 0x98BADCFE;
        var d = 0x10325476;
        for (var k = 0; k < x.length; k += 16) {
            var AA = a, BB = b, CC = c, DD = d;
            a = FF(a, b, c, d, x[k + 0], 7, 0xD76AA478);
            d = FF(d, a, b, c, x[k + 1], 12, 0xE8C7B756);
            c = FF(c, d, a, b, x[k + 2], 17, 0x242070DB);
            b = FF(b, c, d, a, x[k + 3], 22, 0xC1BDCEEE);
            a = FF(a, b, c, d, x[k + 4], 7, 0xF57C0FAF);
            d = FF(d, a, b, c, x[k + 5], 12, 0x4787C62A);
            c = FF(c, d, a, b, x[k + 6], 17, 0xA8304613);
            b = FF(b, c, d, a, x[k + 7], 22, 0xFD469501);
            a = FF(a, b, c, d, x[k + 8], 7, 0x698098D8);
            d = FF(d, a, b, c, x[k + 9], 12, 0x8B44F7AF);
            c = FF(c, d, a, b, x[k + 10], 17, 0xFFFF5BB1);
            b = FF(b, c, d, a, x[k + 11], 22, 0x895CD7BE);
            a = FF(a, b, c, d, x[k + 12], 7, 0x6B901122);
            d = FF(d, a, b, c, x[k + 13], 12, 0xFD987193);
            c = FF(c, d, a, b, x[k + 14], 17, 0xA679438E);
            b = FF(b, c, d, a, x[k + 15], 22, 0x49B40821);
            a = GG(a, b, c, d, x[k + 1], 5, 0xF61E2562);
            d = GG(d, a, b, c, x[k + 6], 9, 0xC040B340);
            c = GG(c, d, a, b, x[k + 11], 14, 0x265E5A51);
            b = GG(b, c, d, a, x[k + 0], 20, 0xE9B6C7AA);
            a = GG(a, b, c, d, x[k + 5], 5, 0xD62F105D);
            d = GG(d, a, b, c, x[k + 10], 9, 0x02441453);
            c = GG(c, d, a, b, x[k + 15], 14, 0xD8A1E681);
            b = GG(b, c, d, a, x[k + 4], 20, 0xE7D3FBC8);
            a = GG(a, b, c, d, x[k + 9], 5, 0x21E1CDE6);
            d = GG(d, a, b, c, x[k + 14], 9, 0xC33707D6);
            c = GG(c, d, a, b, x[k + 3], 14, 0xF4D50D87);
            b = GG(b, c, d, a, x[k + 8], 20, 0x455A14ED);
            a = GG(a, b, c, d, x[k + 13], 5, 0xA9E3E905);
            d = GG(d, a, b, c, x[k + 2], 9, 0xFCEFA3F8);
            c = GG(c, d, a, b, x[k + 7], 14, 0x676F02D9);
            b = GG(b, c, d, a, x[k + 12], 20, 0x8D2A4C8A);
            a = HH(a, b, c, d, x[k + 5], 4, 0xFFFA3942);
            d = HH(d, a, b, c, x[k + 8], 11, 0x8771F681);
            c = HH(c, d, a, b, x[k + 11], 16, 0x6D9D6122);
            b = HH(b, c, d, a, x[k + 14], 23, 0xFDE5380C);
            a = HH(a, b, c, d, x[k + 1], 4, 0xA4BEEA44);
            d = HH(d, a, b, c, x[k + 4], 11, 0x4BDECFA9);
            c = HH(c, d, a, b, x[k + 7], 16, 0xF6BB4B60);
            b = HH(b, c, d, a, x[k + 10], 23, 0xBEBFBC70);
            a = HH(a, b, c, d, x[k + 13], 4, 0x289B7EC6);
            d = HH(d, a, b, c, x[k + 0], 11, 0xEAA127FA);
            c = HH(c, d, a, b, x[k + 3], 16, 0xD4EF3085);
            b = HH(b, c, d, a, x[k + 6], 23, 0x04881D05);
            a = HH(a, b, c, d, x[k + 9], 4, 0xD9D4D039);
            d = HH(d, a, b, c, x[k + 12], 11, 0xE6DB99E5);
            c = HH(c, d, a, b, x[k + 15], 16, 0x1FA27CF8);
            b = HH(b, c, d, a, x[k + 2], 23, 0xC4AC5665);
            a = II(a, b, c, d, x[k + 0], 6, 0xF4292244);
            d = II(d, a, b, c, x[k + 7], 10, 0x432AFF97);
            c = II(c, d, a, b, x[k + 14], 15, 0xAB9423A7);
            b = II(b, c, d, a, x[k + 5], 21, 0xFC93A039);
            a = II(a, b, c, d, x[k + 12], 6, 0x655B59C3);
            d = II(d, a, b, c, x[k + 3], 10, 0x8F0CCC92);
            c = II(c, d, a, b, x[k + 10], 15, 0xFFEFF47D);
            b = II(b, c, d, a, x[k + 1], 21, 0x85845DD1);
            a = II(a, b, c, d, x[k + 8], 6, 0x6FA87E4F);
            d = II(d, a, b, c, x[k + 15], 10, 0xFE2CE6E0);
            c = II(c, d, a, b, x[k + 6], 15, 0xA3014314);
            b = II(b, c, d, a, x[k + 13], 21, 0x4E0811A1);
            a = II(a, b, c, d, x[k + 4], 6, 0xF7537E82);
            d = II(d, a, b, c, x[k + 11], 10, 0xBD3AF235);
            c = II(c, d, a, b, x[k + 2], 15, 0x2AD7D2BB);
            b = II(b, c, d, a, x[k + 9], 21, 0xEB86D391);
            a = AddUnsigned(a, AA);
            b = AddUnsigned(b, BB);
            c = AddUnsigned(c, CC);
            d = AddUnsigned(d, DD);
        }
        return (WordToHex(a) + WordToHex(b) + WordToHex(c) + WordToHex(d)).toLowerCase();
    }

    // ---------- 通用 protobuf wire 解码（央视频页面数据） ----------
    function pbReadVarint(bytes, state) {
        var result = 0;
        var factor = 1;
        var count = 0;
        while (state.pos < bytes.length) {
            var b = bytes[state.pos++];
            result += (b & 0x7f) * factor;
            factor *= 128;
            count++;
            if (!(b & 0x80)) return result;
            if (count > 10) throw new Error('bad varint');
        }
        throw new Error('eof varint');
    }

    function pbDecodeUtf8(bytes) {
        if (typeof TextDecoder !== 'undefined') {
            try {
                return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
            } catch (e) {}
        }
        var out = '';
        for (var i = 0; i < bytes.length;) {
            var c = bytes[i++];
            if (c < 0x80) out += String.fromCharCode(c);
            else if (c < 0xe0) {
                var c2 = bytes[i++];
                out += String.fromCharCode(((c & 0x1f) << 6) | (c2 & 0x3f));
            } else if (c < 0xf0) {
                var c3 = bytes[i++], c4 = bytes[i++];
                out += String.fromCharCode(((c & 0x0f) << 12) | ((c3 & 0x3f) << 6) | (c4 & 0x3f));
            } else {
                var c5 = bytes[i++], c6 = bytes[i++], c7 = bytes[i++];
                var cp = ((c & 0x07) << 18) | ((c5 & 0x3f) << 12) | ((c6 & 0x3f) << 6) | (c7 & 0x3f);
                cp -= 0x10000;
                out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
            }
        }
        return out;
    }

    function pbIsPrintable(text) {
        if (!text) return false;
        for (var i = 0; i < text.length; i++) {
            var code = text.charCodeAt(i);
            if (code === 0xfffd) return false;
            if (code < 0x20 && code !== 9 && code !== 10 && code !== 13) return false;
        }
        return true;
    }

    function pbParseFields(bytes) {
        var fields = [];
        var state = { pos: 0 };
        while (state.pos < bytes.length) {
            var key = pbReadVarint(bytes, state);
            var field = key >> 3;
            var wire = key & 7;
            if (!field) throw new Error('bad field');
            if (wire === 0) {
                fields.push({ f: field, w: 0, v: pbReadVarint(bytes, state) });
            } else if (wire === 1) {
                if (state.pos + 8 > bytes.length) throw new Error('eof 64');
                fields.push({ f: field, w: 1 });
                state.pos += 8;
            } else if (wire === 2) {
                var len = pbReadVarint(bytes, state);
                if (state.pos + len > bytes.length) throw new Error('eof len');
                fields.push({ f: field, w: 2, bytes: bytes.subarray(state.pos, state.pos + len) });
                state.pos += len;
            } else if (wire === 5) {
                if (state.pos + 4 > bytes.length) throw new Error('eof 32');
                fields.push({ f: field, w: 5 });
                state.pos += 4;
            } else {
                throw new Error('bad wire');
            }
        }
        return fields;
    }

    function pbDecodeTree(bytes) {
        var fields = pbParseFields(bytes);
        for (var i = 0; i < fields.length; i++) {
            var field = fields[i];
            if (field.w !== 2) continue;
            var raw = field.bytes;
            var text = pbDecodeUtf8(raw);
            if (pbIsPrintable(text)) {
                field.str = text;
            } else {
                try {
                    field.msg = pbDecodeTree(raw);
                } catch (e) {
                    field.bytes = raw;
                }
            }
        }
        return fields;
    }

    function pbField(msg, f) {
        if (!msg) return null;
        for (var i = 0; i < msg.length; i++) {
            if (msg[i].f === f) return msg[i];
        }
        return null;
    }

    function pbStr(msg, f) {
        var field = pbField(msg, f);
        return field && typeof field.str === 'string' ? field.str : '';
    }

    function pbNum(msg, f) {
        var field = pbField(msg, f);
        if (!field) return null;
        if (field.w === 0) return field.v;
        if (field.str != null) return Number(field.str);
        return null;
    }

    // ---------- 页面框架 ----------
    function createPage(config) {
        var pageSize = config.pageSize || PAGE_SIZE_DEFAULT;
        var el = {
            tabs: document.getElementById('tabs'),
            grid: document.getElementById('grid'),
            searchWrap: document.getElementById('search'),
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

        var state = {
            mode: 'channel',
            channelId: config.channels && config.channels.length ? config.channels[0].id : '',
            keyword: '',
            page: 1,
            hasNext: false,
            totalPages: 1,
            loadToken: 0,
            items: [],
            episodes: null
        };
        var overlayPushed = false;

        function showStatus(text, isError, withRetry) {
            el.statusText.textContent = text;
            el.status.classList.toggle('error', !!isError);
            el.status.classList.toggle('no-retry', !withRetry);
            el.status.classList.add('visible');
        }

        function hideStatus() {
            el.status.classList.remove('visible', 'error', 'no-retry');
        }

        function play(url) {
            if (!url) return;
            overlayPushed = false;
            location.href = url;
        }

        function renderTabs() {
            el.tabs.textContent = '';
            var channels = config.channels || [];
            for (var i = 0; i < channels.length; i++) {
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
                        if (el.searchInput) el.searchInput.value = '';
                        loadList();
                    });
                    el.tabs.appendChild(btn);
                })(channels[i]);
            }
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
            if (item.image) img.src = item.image;
            else poster.className = 'poster no-image';
            img.addEventListener('error', function () {
                poster.className = 'poster no-image';
            });
            poster.appendChild(img);

            var fallback = document.createElement('div');
            fallback.className = 'poster-fallback';
            var fbLogo = document.createElement('div');
            fbLogo.className = 'fb-logo';
            fbLogo.textContent = config.logoText || config.brand || 'TV';
            var fbTitle = document.createElement('div');
            fbTitle.className = 'fb-title';
            fbTitle.textContent = item.title || '';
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
            title.textContent = item.title || '';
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
            for (var i = 0; i < pageSize; i++) {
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
            var list = state.items.slice(0, pageSize);
            for (var i = 0; i < list.length; i++) {
                el.grid.appendChild(makeCard(list[i]));
            }
            for (var j = list.length; j < pageSize; j++) {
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

        function loadList() {
            renderTabs();
            var token = ++state.loadToken;
            hideStatus();
            renderSkeletonGrid();
            el.prevBtn.disabled = true;
            el.nextBtn.disabled = true;
            var ctx = {
                mode: state.mode,
                channelId: state.channelId,
                keyword: state.keyword,
                page: state.page
            };
            Promise.resolve().then(function () {
                return config.fetchList(ctx);
            }).then(function (result) {
                if (token !== state.loadToken) return;
                result = result || {};
                state.items = result.items || [];
                state.hasNext = !!result.hasNext;
                state.totalPages = result.totalPages ? Number(result.totalPages) : Math.max(1, state.page);
                if (state.mode !== 'search') state.totalPages = Math.max(1, state.page);
                renderGrid();
                updatePager();
                if (!state.items.length) {
                    showStatus('没有找到相关内容', false, false);
                }
            }, function () {
                if (token !== state.loadToken) return;
                el.grid.textContent = '';
                state.items = [];
                state.hasNext = false;
                updatePager();
                showStatus('加载失败，请检查网络后重试', true, true);
            });
        }

        function doSearch() {
            if (!config.search) return;
            var keyword = el.searchInput ? el.searchInput.value.trim() : '';
            if (!keyword) {
                if (el.searchInput) el.searchInput.focus();
                return;
            }
            state.mode = 'search';
            state.keyword = keyword;
            state.page = 1;
            loadList();
        }

        function normalizeEpisode(ep, index) {
            if (!ep) return null;
            return {
                title: ep.title || ('第' + (index + 1) + '集'),
                sub: ep.sub || '',
                playUrl: ep.playUrl || '',
                vid: ep.vid || '',
                cid: ep.cid || ''
            };
        }

        function renderEpisodeSkeleton() {
            el.epGrid.textContent = '';
            for (var i = 0; i < EP_PAGE_SIZE; i++) {
                var cell = document.createElement('div');
                cell.className = 'ep-btn is-skeleton';
                el.epGrid.appendChild(cell);
            }
        }

        function renderEpisodes() {
            var eps = state.episodes;
            el.epGrid.textContent = '';
            if (!eps) return;
            if (!eps.list.length) {
                var empty = document.createElement('div');
                empty.className = 'ep-empty';
                empty.textContent = '暂无可播放剧集';
                el.epGrid.appendChild(empty);
                return;
            }
            var start = (eps.page - 1) * EP_PAGE_SIZE;
            var pageItems = eps.list.slice(start, start + EP_PAGE_SIZE);
            for (var i = 0; i < pageItems.length; i++) {
                (function (ep) {
                    var btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'ep-btn';
                    btn.textContent = ep.title;
                    btn.title = ep.sub ? ep.title + ' - ' + ep.sub : ep.title;
                    btn.addEventListener('click', function () {
                        if (config.onEpisodeClick) {
                            var result = config.onEpisodeClick(ep, pageApi);
                            if (result === false) return;
                            if (typeof result === 'string' && result) {
                                play(result);
                                return;
                            }
                            if (result && typeof result.then === 'function') {
                                result.then(function (url) {
                                    if (typeof url === 'string' && url) play(url);
                                }, function () {
                                    showStatus('播放失败，请重试', true, false);
                                });
                                return;
                            }
                        }
                        play(ep.playUrl);
                    });
                    el.epGrid.appendChild(btn);
                })(pageItems[i]);
            }
            updateEpisodePager();
        }

        function updateEpisodePager() {
            var eps = state.episodes;
            if (!eps) return;
            var totalPages = Math.max(1, Math.ceil(eps.list.length / EP_PAGE_SIZE));
            eps.totalPages = totalPages;
            el.epPrev.disabled = eps.page <= 1;
            el.epNext.disabled = eps.page >= totalPages;
            el.epPageInfo.textContent = totalPages > 1 ? '第 ' + eps.page + ' / ' + totalPages + ' 页' : '';
        }

        function loadEpisodes() {
            var eps = state.episodes;
            if (!eps) return;
            var token = eps.loadToken = (eps.loadToken || 0) + 1;
            updateEpisodePager();
            renderEpisodeSkeleton();
            Promise.resolve().then(function () {
                return config.loadEpisodes(eps.item);
            }).then(function (result) {
                if (state.episodes !== eps || token !== eps.loadToken) return;
                result = result || {};
                if (result.directPlayUrl) {
                    closeEpisodes(false);
                    play(result.directPlayUrl);
                    return;
                }
                var raw = result.episodes || [];
                var list = [];
                for (var i = 0; i < raw.length; i++) {
                    var ep = normalizeEpisode(raw[i], i);
                    if (ep && (ep.playUrl || ep.vid)) list.push(ep);
                }
                if (!list.length && result.fallbackPlayUrl) {
                    closeEpisodes(false);
                    play(result.fallbackPlayUrl);
                    return;
                }
                if (list.length <= 1 && eps.item.kind !== 'series' && result.fallbackPlayUrl) {
                    closeEpisodes(false);
                    play(result.fallbackPlayUrl);
                    return;
                }
                if (list.length === 1 && eps.item.kind !== 'series') {
                    closeEpisodes(false);
                    play(list[0].playUrl);
                    return;
                }
                eps.list = list;
                eps.page = 1;
                renderEpisodes();
            }, function () {
                if (state.episodes !== eps || token !== eps.loadToken) return;
                if (eps.item && eps.item.playUrl) {
                    closeEpisodes(false);
                    play(eps.item.playUrl);
                    return;
                }
                el.epGrid.textContent = '';
                var err = document.createElement('div');
                err.className = 'ep-empty';
                err.textContent = '剧集加载失败，请返回后重试';
                el.epGrid.appendChild(err);
            });
        }

        function openEpisodes(item) {
            state.episodes = {
                item: item,
                list: [],
                page: 1,
                totalPages: 1,
                loadToken: 0
            };
            el.epTitle.textContent = item.title || '';
            var subParts = [];
            if (item.videoCount > 1) subParts.push('共 ' + item.videoCount + ' 集');
            if (item.sub) subParts.push(item.sub);
            el.epSub.textContent = subParts.join(' · ');
            el.overlay.classList.remove('hidden');
            document.body.classList.add('overlay-open');
            if (!overlayPushed) {
                try {
                    history.pushState({ tvbroTvEpisodes: true }, '', location.href);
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
                try { history.back(); } catch (e) {}
            } else if (fromHistory) {
                overlayPushed = false;
            }
        }

        var pageApi = {
            play: play,
            openEpisodes: openEpisodes,
            showStatus: showStatus,
            hideStatus: hideStatus
        };

        function openItem(item) {
            if (config.onItemClick) {
                var result = config.onItemClick(item, pageApi);
                if (typeof result === 'string' && result) {
                    play(result);
                    return;
                }
                if (result && typeof result.then === 'function') {
                    result.then(function (url) {
                        if (typeof url === 'string' && url) play(url);
                    }, function () {
                        showStatus('打开失败，请重试', true, false);
                    });
                    return;
                }
                if (result === false) return;
            }
            if (item.kind === 'series' && config.loadEpisodes) {
                openEpisodes(item);
                return;
            }
            if (item.playUrl) {
                play(item.playUrl);
                return;
            }
            if (config.loadEpisodes) {
                openEpisodes(item);
                return;
            }
            showStatus('暂无可播放内容', true, false);
        }

        function bindEvents() {
            if (config.search) {
                el.searchBtn.addEventListener('click', doSearch);
                el.searchInput.addEventListener('keydown', function (e) {
                    var key = e.key || '';
                    if (key === 'Enter' || e.keyCode === 13) {
                        e.preventDefault();
                        doSearch();
                    }
                });
            } else if (el.searchWrap) {
                el.searchWrap.classList.add('hidden');
            }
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
                if (state.episodes) loadEpisodes();
                else loadList();
            });
            el.epBack.addEventListener('click', function () {
                closeEpisodes(false);
            });
            el.epPrev.addEventListener('click', function () {
                var eps = state.episodes;
                if (!eps || eps.page <= 1) return;
                eps.page -= 1;
                renderEpisodes();
            });
            el.epNext.addEventListener('click', function () {
                var eps = state.episodes;
                if (!eps || eps.page >= eps.totalPages) return;
                eps.page += 1;
                renderEpisodes();
            });
            window.addEventListener('popstate', function () {
                if (!el.overlay.classList.contains('hidden')) closeEpisodes(true);
            });
            document.addEventListener('keydown', function (e) {
                if ((e.key === 'Escape' || e.keyCode === 27) && !el.overlay.classList.contains('hidden')) {
                    closeEpisodes(false);
                }
            });
        }

        bindEvents();
        renderTabs();
        loadList();
    }

    global.TV = {
        toHttps: toHttps,
        stripHtml: stripHtml,
        pad2: pad2,
        buildApiUrl: buildApiUrl,
        request: request,
        fetchJson: fetchJson,
        fetchText: fetchText,
        fetchBinary: fetchBinary,
        extractJsObject: extractJsObject,
        md5: md5,
        pb: {
            decodeTree: pbDecodeTree,
            field: pbField,
            str: pbStr,
            num: pbNum
        },
        createPage: createPage
    };
})(window);
