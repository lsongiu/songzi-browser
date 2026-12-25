// 爱奇艺、腾讯视频网页版在现代浏览器上能正常播放，但在较旧的 Android WebView（Chrome < 64 等）上会因缺少
// ResizeObserver / Array.flat / Promise.allSettled / AbortController 等 API 黑屏或卡在广告后。
// 这里只对爱奇艺和腾讯视频播放域名补齐这些常用 API，已存在时不做任何修改，避免影响其他站点。
(function () {
    'use strict';
    try {
        var host = location.hostname;
        var isIqiyi = /(^|\.)(iqiyi|qiyi)\.com$/.test(host);
        var isTencentVideo = /^(m\.)?(v|film)\.qq\.com$/.test(host);
        if (!isIqiyi && !isTencentVideo) return;
    } catch (e) {
        return;
    }
    var W = window;
    if (W.__tvbroSiteCompat) return;
    W.__tvbroSiteCompat = true;
    var define = function (obj, name, value) {
        if (!obj || obj[name] !== undefined) return;
        try {
            Object.defineProperty(obj, name, { value: value, writable: true, configurable: true });
        } catch (e) {
            try { obj[name] = value; } catch (e2) {}
        }
    };

    // globalThis
    if (typeof W.globalThis === 'undefined') {
        try { W.globalThis = W; } catch (e) {}
    }

    // Array.from / Object.assign（Chrome 45 以下缺失）
    define(Array, 'from', function (iterable, mapFn, thisArg) {
        var out = [];
        if (iterable != null) {
            var it = (typeof Symbol !== 'undefined' && Symbol.iterator && iterable[Symbol.iterator])
                ? iterable[Symbol.iterator]() : null;
            if (it) {
                var step;
                while (!(step = it.next()).done) out.push(step.value);
            } else {
                for (var i = 0; i < iterable.length; i++) out.push(iterable[i]);
            }
        }
        if (typeof mapFn === 'function') {
            for (var j = 0; j < out.length; j++) out[j] = mapFn.call(thisArg, out[j], j);
        }
        return out;
    });
    define(Object, 'assign', function (target) {
        if (target == null) throw new TypeError('Cannot convert undefined or null to object');
        var to = Object(target);
        for (var i = 1; i < arguments.length; i++) {
            var src = arguments[i];
            if (src == null) continue;
            for (var k in src) {
                if (Object.prototype.hasOwnProperty.call(src, k)) to[k] = src[k];
            }
        }
        return to;
    });

    // Array.prototype.flat / flatMap
    define(Array.prototype, 'flat', function (depth) {
        var d = depth === undefined ? 1 : Number(depth);
        var out = [];
        (function flatten(arr, level) {
            for (var i = 0; i < arr.length; i++) {
                if (i in arr) {
                    var v = arr[i];
                    if (level > 0 && Object.prototype.toString.call(v) === '[object Array]') {
                        flatten(v, level - 1);
                    } else {
                        out.push(v);
                    }
                }
            }
        })(this, isNaN(d) ? 1 : d);
        return out;
    });
    define(Array.prototype, 'flatMap', function (fn, thisArg) {
        return this.map(fn, thisArg).flat();
    });
    define(Array.prototype, 'at', function (index) {
        var n = Number(index) || 0;
        if (n < 0) n += this.length;
        return this[n];
    });
    define(Array.prototype, 'findLast', function (fn, thisArg) {
        for (var i = this.length - 1; i >= 0; i--) {
            if (fn.call(thisArg, this[i], i, this)) return this[i];
        }
        return undefined;
    });
    define(Array.prototype, 'findLastIndex', function (fn, thisArg) {
        for (var i = this.length - 1; i >= 0; i--) {
            if (fn.call(thisArg, this[i], i, this)) return i;
        }
        return -1;
    });

    // String.prototype.replaceAll / at / matchAll
    define(String.prototype, 'replaceAll', function (search, replacement) {
        if (search instanceof RegExp) {
            if (!search.global) throw new TypeError('replaceAll must be called with a global RegExp');
            return this.replace(search, replacement);
        }
        return this.split(String(search)).join(String(replacement));
    });
    define(String.prototype, 'at', function (index) {
        var n = Number(index) || 0;
        if (n < 0) n += this.length;
        return this.charAt(n) || undefined;
    });
    define(String.prototype, 'matchAll', function (regexp) {
        var flags = '';
        if (regexp instanceof RegExp) {
            flags = regexp.flags;
            if (flags == null) {
                flags = (regexp.global ? 'g' : '') + (regexp.ignoreCase ? 'i' : '') + (regexp.multiline ? 'm' : '');
            }
        }
        var re = regexp instanceof RegExp
            ? new RegExp(regexp.source, flags.indexOf('g') >= 0 ? flags : flags + 'g')
            : new RegExp(regexp, 'g');
        var str = String(this);
        var result = [];
        var m;
        while ((m = re.exec(str)) !== null) {
            result.push(m);
            if (m[0] === '') re.lastIndex += 1;
        }
        if (typeof Symbol !== 'undefined' && Symbol.iterator) {
            result[Symbol.iterator] = function () {
                var i = 0;
                return { next: function () { return i < result.length ? { value: result[i++], done: false } : { value: undefined, done: true }; } };
            };
        }
        return result;
    });

    // Object.fromEntries / hasOwn
    define(Object, 'fromEntries', function (iterable) {
        var obj = {};
        if (!iterable) return obj;
        var list = (typeof Symbol !== 'undefined' && Symbol.iterator &&
            typeof iterable[Symbol.iterator] === 'function') ? Array.from(iterable) : iterable;
        for (var i = 0; i < list.length; i++) {
            var entry = list[i];
            if (entry) obj[entry[0]] = entry[1];
        }
        return obj;
    });
    define(Object, 'hasOwn', function (obj, key) {
        return Object.prototype.hasOwnProperty.call(Object(obj), key);
    });

    // Promise.prototype.finally / allSettled / any
    define(Promise.prototype, 'finally', function (fn) {
        var P = this.constructor || Promise;
        return this.then(
            function (value) { return P.resolve(typeof fn === 'function' ? fn() : undefined).then(function () { return value; }); },
            function (reason) { return P.resolve(typeof fn === 'function' ? fn() : undefined).then(function () { throw reason; }); }
        );
    });
    define(Promise, 'allSettled', function (iterable) {
        var list = Array.from(iterable || []);
        return Promise.all(list.map(function (p) {
            return Promise.resolve(p).then(
                function (value) { return { status: 'fulfilled', value: value }; },
                function (reason) { return { status: 'rejected', reason: reason }; }
            );
        }));
    });
    if (typeof Promise.any !== 'function') {
        define(Promise, 'any', function (iterable) {
            var list = Array.from(iterable || []);
            return new Promise(function (resolve, reject) {
                var left = list.length;
                if (!left) { reject(new Error('All promises were rejected')); return; }
                var errors = [];
                list.forEach(function (p, i) {
                    Promise.resolve(p).then(resolve, function (err) {
                        errors[i] = err;
                        if (--left === 0) reject(new Error('All promises were rejected'));
                    });
                });
            });
        });
    }

    // queueMicrotask
    if (typeof W.queueMicrotask !== 'function') {
        W.queueMicrotask = function (fn) {
            Promise.resolve().then(fn);
        };
    }

    // AggregateError
    if (typeof W.AggregateError !== 'function') {
        W.AggregateError = function (errors, message) {
            var err = new Error(message);
            err.name = 'AggregateError';
            err.errors = Array.from(errors || []);
            return err;
        };
    }

    // WeakRef / FinalizationRegistry（弱引用保底实现）
    if (typeof W.WeakRef !== 'function') {
        W.WeakRef = function (target) {
            this._target = target;
            this.deref = function () { return this._target; };
        };
    }
    if (typeof W.FinalizationRegistry !== 'function') {
        W.FinalizationRegistry = function () {
            this.register = function () {};
            this.unregister = function () {};
        };
    }

    // structuredClone
    if (typeof W.structuredClone !== 'function') {
        W.structuredClone = function (value) {
            try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
        };
    }

    // crypto.randomUUID
    try {
        if (W.crypto && typeof W.crypto.randomUUID !== 'function') {
            var uuid = function () {
                var bytes = new Uint8Array(16);
                if (W.crypto.getRandomValues) W.crypto.getRandomValues(bytes);
                else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
                bytes[6] = (bytes[6] & 0x0f) | 0x40;
                bytes[8] = (bytes[8] & 0x3f) | 0x80;
                var hex = [];
                for (var j = 0; j < 16; j++) hex.push((bytes[j] < 16 ? '0' : '') + bytes[j].toString(16));
                return hex.slice(0, 4).join('') + '-' + hex.slice(4, 6).join('') + '-' + hex.slice(6, 8).join('') + '-' +
                    hex.slice(8, 10).join('') + '-' + hex.slice(10, 16).join('');
            };
            try { Object.defineProperty(W.crypto, 'randomUUID', { value: uuid, configurable: true }); } catch (e2) { W.crypto.randomUUID = uuid; }
        }
    } catch (e) {}

    // AbortController / AbortSignal
    if (typeof W.AbortController !== 'function') {
        var SimpleSignal = function () {
            this.aborted = false;
            this.reason = undefined;
            this.onabort = null;
            this._listeners = [];
        };
        SimpleSignal.prototype.addEventListener = function (type, fn) {
            if (type === 'abort' && typeof fn === 'function' && this._listeners.indexOf(fn) < 0) this._listeners.push(fn);
        };
        SimpleSignal.prototype.removeEventListener = function (type, fn) {
            if (type !== 'abort') return;
            var i = this._listeners.indexOf(fn);
            if (i >= 0) this._listeners.splice(i, 1);
        };
        SimpleSignal.prototype.throwIfAborted = function () {
            if (this.aborted) {
                var err = this.reason instanceof Error ? this.reason : new Error('AbortError');
                if (!err.name || err.name === 'Error') err.name = 'AbortError';
                throw err;
            }
        };
        SimpleSignal.prototype.dispatchEvent = function (event) {
            event = event || {};
            event.target = this;
            event.currentTarget = this;
            if (typeof this.onabort === 'function') { try { this.onabort(event); } catch (e) {} }
            for (var i = 0; i < this._listeners.length; i++) { try { this._listeners[i].call(this, event); } catch (e) {} }
            return true;
        };
        var SimpleController = function () {
            this.signal = new SimpleSignal();
        };
        SimpleController.prototype.abort = function (reason) {
            if (this.signal.aborted) return;
            this.signal.aborted = true;
            this.signal.reason = reason;
            this.signal.dispatchEvent({ type: 'abort' });
        };
        W.AbortSignal = SimpleSignal;
        W.AbortController = SimpleController;
        if (typeof SimpleSignal.timeout !== 'function') {
            SimpleSignal.timeout = function (ms) {
                var c = new SimpleController();
                setTimeout(function () { c.abort(new Error('TimeoutError')); }, Number(ms) || 0);
                return c.signal;
            };
        }
        if (typeof SimpleSignal.abort !== 'function') {
            SimpleSignal.abort = function (reason) {
                var c = new SimpleController();
                c.abort(reason);
                return c.signal;
            };
        }
        var makeAbortError = function (reason) {
            var err = new Error('AbortError');
            err.name = 'AbortError';
            if (reason !== undefined) err.cause = reason;
            return err;
        };
        var sanitizeSignalInit = function (init) {
            if (!init || !init.signal || !(init.signal instanceof SimpleSignal)) return init;
            var copy = {};
            for (var k in init) {
                if (Object.prototype.hasOwnProperty.call(init, k) && k !== 'signal') copy[k] = init[k];
            }
            return copy;
        };
        // 原生 Request 不认识 SimpleSignal，包装一下把 signal 摘掉并暂存到请求对象上
        var nativeRequest = W.Request;
        if (typeof nativeRequest === 'function') {
            var CompatRequest = function (input, init) {
                if (!(this instanceof CompatRequest)) return new CompatRequest(input, init);
                var initSignal = init && init.signal;
                var inheritedSignal = input && input.__tvbroSignal;
                var signal = initSignal instanceof SimpleSignal
                    ? initSignal
                    : (initSignal ? null : (inheritedSignal instanceof SimpleSignal ? inheritedSignal : null));
                var cleanInit = sanitizeSignalInit(init);
                var req = new nativeRequest(input, cleanInit);
                if (signal instanceof SimpleSignal) {
                    try { req.__tvbroSignal = signal; } catch (e) {}
                }
                return req;
            };
            CompatRequest.prototype = nativeRequest.prototype;
            try { Object.setPrototypeOf(CompatRequest, nativeRequest); } catch (e) {}
            try {
                for (var rk in nativeRequest) {
                    if (Object.prototype.hasOwnProperty.call(nativeRequest, rk)) {
                        try { CompatRequest[rk] = nativeRequest[rk]; } catch (e) {}
                    }
                }
            } catch (e) {}
            try { Object.defineProperty(CompatRequest.prototype, 'constructor', { value: CompatRequest, configurable: true }); } catch (e) {}
            try { W.Request = CompatRequest; } catch (e) {
                try { Object.defineProperty(W, 'Request', { value: CompatRequest, writable: true, configurable: true }); } catch (e2) {}
            }
        }
        // 让 fetch 响应中止信号（原生 fetch 不认识该信号对象，调用前需摘掉 signal）
        var nativeFetch = W.fetch;
        if (typeof nativeFetch === 'function') {
            W.fetch = function (input, init) {
                var signal = init && init.signal;
                if (!signal) {
                    if (input && input.__tvbroSignal instanceof SimpleSignal) signal = input.__tvbroSignal;
                    else if (input && input.signal instanceof SimpleSignal) signal = input.signal;
                }
                if (!(signal instanceof SimpleSignal)) return nativeFetch.apply(W, arguments);
                var args;
                if (init && init.signal instanceof SimpleSignal) {
                    args = [input, sanitizeSignalInit(init)];
                } else {
                    args = [input, init];
                }
                if (signal.aborted) return Promise.reject(makeAbortError(signal.reason));
                var p;
                try { p = nativeFetch.apply(W, args); } catch (e) { return Promise.reject(e); }
                return new Promise(function (resolve, reject) {
                    var settled = false;
                    var onAbort = function () {
                        if (!settled) {
                            settled = true;
                            reject(makeAbortError(signal.reason));
                        }
                    };
                    signal.addEventListener('abort', onAbort);
                    p.then(function (v) {
                        if (!settled) {
                            settled = true;
                            signal.removeEventListener('abort', onAbort);
                            resolve(v);
                        }
                    }, function (e) {
                        if (!settled) {
                            settled = true;
                            signal.removeEventListener('abort', onAbort);
                            reject(e);
                        }
                    });
                });
            };
        }
    }

    // ResizeObserver（爱奇艺/腾讯播放器会无条件使用；旧 WebView 没有，用轮询实现保底）
    if (typeof W.ResizeObserver !== 'function') {
        var rectOf = function (el) {
            var r = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
            try {
                var b = el.getBoundingClientRect();
                r = { top: b.top, left: b.left, right: b.right, bottom: b.bottom, width: b.width, height: b.height, x: b.left, y: b.top };
            } catch (e) {}
            return r;
        };
        var sameRect = function (a, b) {
            return !!a && !!b && a.top === b.top && a.left === b.left &&
                a.width === b.width && a.height === b.height;
        };
        var ResizeObserver = function (callback) {
            if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
            this._callback = callback;
            this._elements = [];
            this._last = [];
            this._timer = null;
        };
        ResizeObserver.prototype._check = function (force) {
            var entries = [];
            for (var i = this._elements.length - 1; i >= 0; i--) {
                var el = this._elements[i];
                var connected = false;
                if (el) {
                    if (typeof el.isConnected === 'boolean') {
                        connected = el.isConnected;
                    } else {
                        try {
                            connected = !!(el.ownerDocument && el.ownerDocument.documentElement &&
                                el.ownerDocument.documentElement.contains(el));
                        } catch (e) {}
                    }
                }
                if (!el || !connected) {
                    this._elements.splice(i, 1);
                    this._last.splice(i, 1);
                    continue;
                }
                var r = rectOf(el);
                if (force || !sameRect(this._last[i], r)) {
                    this._last[i] = r;
                    entries.push({
                        target: el,
                        contentRect: r,
                        borderBoxSize: [{ inlineSize: r.width, blockSize: r.height }],
                        contentBoxSize: [{ inlineSize: r.width, blockSize: r.height }],
                        devicePixelContentBoxSize: []
                    });
                }
            }
            if (entries.length) {
                try { this._callback.call(this, entries, this); } catch (e) {}
            }
        };
        ResizeObserver.prototype._start = function () {
            if (this._timer) return;
            var self = this;
            this._timer = setInterval(function () { self._check(false); }, 200);
        };
        ResizeObserver.prototype._stop = function () {
            if (this._timer) {
                clearInterval(this._timer);
                this._timer = null;
            }
        };
        ResizeObserver.prototype.observe = function (el) {
            if (!el) return;
            if (this._elements.indexOf(el) < 0) {
                this._elements.push(el);
                this._last.push(null);
            }
            this._start();
            var self = this;
            setTimeout(function () { self._check(false); }, 0);
        };
        ResizeObserver.prototype.unobserve = function (el) {
            var i = this._elements.indexOf(el);
            if (i >= 0) {
                this._elements.splice(i, 1);
                this._last.splice(i, 1);
            }
            if (!this._elements.length) this._stop();
        };
        ResizeObserver.prototype.disconnect = function () {
            this._elements = [];
            this._last = [];
            this._stop();
        };
        define(W, 'ResizeObserver', ResizeObserver);
    }

    // Intl 补充
    try {
        if (W.Intl && typeof W.Intl.RelativeTimeFormat !== 'function') {
            var RTF = function () {};
            RTF.prototype.format = function (value, unit) { return String(value) + ' ' + String(unit || ''); };
            RTF.prototype.formatToParts = function (value, unit) { return [{ type: 'literal', value: this.format(value, unit) }]; };
            W.Intl.RelativeTimeFormat = RTF;
        }
        if (W.Intl && typeof W.Intl.ListFormat !== 'function') {
            var LF = function () {};
            LF.prototype.format = function (list) { return Array.from(list || []).join(', '); };
            LF.prototype.formatToParts = function (list) { return [{ type: 'literal', value: this.format(list) }]; };
            W.Intl.ListFormat = LF;
        }
        if (W.Intl && typeof W.Intl.Segmenter !== 'function') {
            var Seg = function () {};
            Seg.prototype.segment = function (str) {
                str = String(str || '');
                var arr = str.split('');
                arr[Symbol.iterator] = function () {
                    var i = 0;
                    return { next: function () { return i < arr.length ? { value: { segment: arr[i], index: i++ }, done: false } : { value: undefined, done: true }; } };
                };
                return arr;
            };
            W.Intl.Segmenter = Seg;
        }
    } catch (e) {}

    // URL.canParse
    try {
        if (W.URL && typeof W.URL.canParse !== 'function') {
            W.URL.canParse = function (url, base) {
                try { new URL(url, base); return true; } catch (e) { return false; }
            };
        }
    } catch (e) {}

    // 常用 DOM 补充
    if (W.Element && !W.Element.prototype.replaceChildren) {
        W.Element.prototype.replaceChildren = function () {
            while (this.firstChild) this.removeChild(this.firstChild);
            for (var i = 0; i < arguments.length; i++) {
                var node = arguments[i];
                this.appendChild(node instanceof W.Node ? node : document.createTextNode(String(node)));
            }
        };
    }
    if (W.NodeList && !W.NodeList.prototype.forEach) {
        W.NodeList.prototype.forEach = Array.prototype.forEach;
    }
    if (typeof W.requestIdleCallback !== 'function') {
        W.requestIdleCallback = function (cb) {
            return setTimeout(function () {
                cb({ didTimeout: false, timeRemaining: function () { return 50; } });
            }, 1);
        };
        W.cancelIdleCallback = function (id) { clearTimeout(id); };
    }
})();
