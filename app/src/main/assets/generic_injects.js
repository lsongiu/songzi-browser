//download blobs support
if (!window.tvBroClicksListener) {
    window.tvBroClicksListener = function(e) {
        if (e.target.tagName.toUpperCase() == "A" && e.target.attributes.href.value.toLowerCase().startsWith("blob:")) {
            var fileName = e.target.download;
            var url = e.target.attributes.href.value;
            var xhr=new XMLHttpRequest();
            xhr.open('GET', e.target.attributes.href.value, true);
            xhr.responseType = 'blob';
            xhr.onload = function(e) {
                if (this.status == 200) {
                    var blob = this.response;
                    var reader = new FileReader();
                    reader.readAsDataURL(blob);
                    reader.onloadend = function() {
                        base64data = reader.result;
                        TVBro.takeBlobDownloadData(base64data, fileName, url, blob.type);
                    }
                }
            };
            xhr.send();
            e.stopPropagation();
            e.preventDefault();
        }
    };
    document.addEventListener("click", window.tvBroClicksListener);
}

// context menu support
window.addEventListener("touchstart", function(e) {
    window.TVBRO_activeElement = e.target;
    window.TVBRO_touchStartX = e.touches[0].clientX;
    window.TVBRO_touchStartY = e.touches[0].clientY;
});
// the virtual cursor is a mouse for pages in the desktop view: its long press touches nothing
window.addEventListener("mousemove", function(e) {
    window.TVBRO_activeElement = e.target;
}, {capture: true, passive: true});
// D-pad snapping: the virtual cursor jumps to the nearest interactive element in the pressed direction
if (!window.tvBroSnapInstalled) {
    window.tvBroSnapInstalled = true;
    (function () {
        var currentHighlight = null;

        function ensureHighlightStyle(doc) {
            try {
                if (!doc || doc.getElementById("tvbro-snap-style")) return;
                var style = doc.createElement("style");
                style.id = "tvbro-snap-style";
                style.textContent =
                    ".tvbro-snap-highlight{outline:3px solid #ffb300 !important;outline-offset:2px !important;" +
                    "box-shadow:0 0 0 5px rgba(255,179,0,.35) !important;border-radius:4px !important;}";
                (doc.head || doc.documentElement).appendChild(style);
            } catch (e) {}
        }

        function clearHighlight() {
            try {
                if (currentHighlight) {
                    var el = currentHighlight.el;
                    if (el && el.classList) el.classList.remove("tvbro-snap-highlight");
                    currentHighlight = null;
                }
                var docs = [document];
                for (var i = 0; i < docs.length; i++) {
                    var stale = docs[i].querySelectorAll ? docs[i].querySelectorAll(".tvbro-snap-highlight") : [];
                    for (var j = 0; j < stale.length; j++) stale[j].classList.remove("tvbro-snap-highlight");
                }
            } catch (e) {}
        }

        function highlight(el) {
            try {
                clearHighlight();
                ensureHighlightStyle(el.ownerDocument);
                el.classList.add("tvbro-snap-highlight");
                currentHighlight = { el: el };
            } catch (e) {}
        }

        var INTERACTIVE_SELECTOR =
            'a[href],area[href],button,input:not([type="hidden"]),select,textarea,summary,label,' +
            '[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[role="menuitem"],' +
            '[role="option"],[role="switch"],[role="combobox"],[tabindex],[onclick],' +
            '[contenteditable="true"],[contenteditable=""],audio[controls],video[controls]';

        function isUsable(el, style, vw, vh) {
            if (!el || !style) return false;
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
            if (parseFloat(style.opacity) === 0) return false;
            if (el.disabled) return false;
            if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return false;
            var tag = (el.tagName || "").toUpperCase();
            if (tag === "HTML" || tag === "BODY" || tag === "IFRAME" || tag === "FRAME") return false;
            if (style.pointerEvents === "none") return false;
            if (el.hasAttribute && el.hasAttribute("tabindex") && el.getAttribute("tabindex") === "-1" &&
                !el.getAttribute("role") && tag !== "A" && tag !== "BUTTON" && tag !== "INPUT" &&
                tag !== "SELECT" && tag !== "TEXTAREA") return false;
            return true;
        }

        function collect(doc, offsetX, offsetY, clip, vw, vh, depth, out) {
            if (!doc || depth > 4) return;
            var list;
            try {
                list = doc.querySelectorAll(INTERACTIVE_SELECTOR);
            } catch (e) {
                return;
            }
            var win = doc.defaultView;
            for (var i = 0; i < list.length; i++) {
                var el = list[i];
                var style = null;
                try {
                    style = (win || window).getComputedStyle(el);
                } catch (e) {
                    continue;
                }
                if (!isUsable(el, style, vw, vh)) continue;
                var r;
                try {
                    r = el.getBoundingClientRect();
                } catch (e) {
                    continue;
                }
                if (!r || r.width < 2 || r.height < 2) continue;
                var left = offsetX + r.left;
                var top = offsetY + r.top;
                var right = left + r.width;
                var bottom = top + r.height;
                // skip overlays and containers that cover nearly all of what is visible
                if (r.width * r.height > vw * vh * 0.75) continue;
                if (r.width > vw * 0.95 && r.height > vh * 0.95) continue;
                // the part that is inside the visible viewport and the frames around it
                var il = Math.max(left, clip.left, 0);
                var it = Math.max(top, clip.top, 0);
                var ir = Math.min(right, clip.right, vw);
                var ib = Math.min(bottom, clip.bottom, vh);
                if (ir - il < 2 || ib - it < 2) continue;
                out.push({
                    el: el,
                    left: left, top: top, right: right, bottom: bottom,
                    visibleLeft: il, visibleTop: it, visibleRight: ir, visibleBottom: ib
                });
            }
            // same-origin frames are searched too, with the offset of the frame inside its parent
            var frames;
            try {
                frames = doc.querySelectorAll("iframe,frame");
            } catch (e) {
                return;
            }
            for (var f = 0; f < frames.length; f++) {
                var frame = frames[f];
                var childDoc = null;
                try {
                    childDoc = frame.contentDocument;
                } catch (e) {
                    continue;
                }
                if (!childDoc) continue;
                var fr;
                try {
                    fr = frame.getBoundingClientRect();
                } catch (e) {
                    continue;
                }
                var fl = offsetX + fr.left + (frame.clientLeft || 0);
                var ft = offsetY + fr.top + (frame.clientTop || 0);
                var fwf = fr.width - (frame.clientLeft || 0) * 2;
                var fhf = fr.height - (frame.clientTop || 0) * 2;
                if (fwf < 2 || fhf < 2) continue;
                var childClip = {
                    left: Math.max(clip.left, fl),
                    top: Math.max(clip.top, ft),
                    right: Math.min(clip.right, fl + fwf),
                    bottom: Math.min(clip.bottom, ft + fhf)
                };
                if (childClip.right - childClip.left < 2 || childClip.bottom - childClip.top < 2) continue;
                collect(childDoc, fl, ft, childClip, vw, vh, depth + 1, out);
            }
        }

        window.tvBroFindSnapTarget = function (directionX, directionY, cursorPxX, cursorPxY, viewWidthPx, viewHeightPx, maxJumpPx) {
            try {
                if (!viewWidthPx || !viewHeightPx) return null;
                var dpr = window.devicePixelRatio || 1;
                var vv = window.visualViewport;
                var scale = vv && vv.scale ? vv.scale : 1;
                // CSS pixels of the layout viewport per pixel of the WebView
                var pxToCss = 1 / (dpr * scale);
                var visibleLeft = vv ? vv.offsetLeft : 0;
                var visibleTop = vv ? vv.offsetTop : 0;
                var vw = vv ? vv.width : window.innerWidth;
                var vh = vv ? vv.height : window.innerHeight;
                if (!vw || !vh) return null;
                // the cursor in CSS pixels of the layout viewport
                var cursorX = visibleLeft + cursorPxX * pxToCss;
                var cursorY = visibleTop + cursorPxY * pxToCss;
                var clip = { left: visibleLeft, top: visibleTop, right: visibleLeft + vw, bottom: visibleTop + vh };
                var maxJumpCss = maxJumpPx && maxJumpPx > 0 ? maxJumpPx * pxToCss : 0;
                var dx = directionX, dy = directionY;
                var len = Math.sqrt(dx * dx + dy * dy);
                if (len === 0) return null;
                dx /= len;
                dy /= len;
                var candidates = [];
                collect(document, 0, 0, clip, vw, vh, 0, candidates);
                var best = null;
                var bestScore = Infinity;
                for (var i = 0; i < candidates.length; i++) {
                    var c = candidates[i];
                    // the center of the visible part of the element
                    var cx = (c.visibleLeft + c.visibleRight) / 2;
                    var cy = (c.visibleTop + c.visibleBottom) / 2;
                    // do not snap to the element the cursor is already inside
                    if (cursorX >= c.left && cursorX <= c.right && cursorY >= c.top && cursorY <= c.bottom) continue;
                    var vx = cx - cursorX;
                    var vy = cy - cursorY;
                    var along = vx * dx + vy * dy;
                    if (along <= 1) continue;
                    // a snap is only a short hop: far targets would make the cursor jump across the page
                    if (maxJumpCss > 0 && Math.sqrt(vx * vx + vy * vy) > maxJumpCss) continue;
                    var perp = Math.abs(vx * -dy + vy * dx);
                    // nearest in the direction, preferring elements well aligned with it
                    var score = along + perp * 2.5;
                    if (score < bestScore) {
                        bestScore = score;
                        best = { el: c.el, cx: cx, cy: cy };
                    }
                }
                if (!best) {
                    clearHighlight();
                    return null;
                }
                highlight(best.el);
                // back from CSS pixels of the layout viewport to pixels of the WebView
                var outX = (best.cx - visibleLeft) / pxToCss;
                var outY = (best.cy - visibleTop) / pxToCss;
                if (!isFinite(outX) || !isFinite(outY)) return null;
                outX = Math.max(0, Math.min(viewWidthPx - 1, outX));
                outY = Math.max(0, Math.min(viewHeightPx - 1, outY));
                return { x: outX, y: outY };
            } catch (e) {
                return null;
            }
        };

        window.tvBroClearSnapHighlight = function () {
            clearHighlight();
        };

        // Direct navigation mode: the D-pad moves the focus between clickable elements of the page,
        // including small custom buttons (icons, player controls) that WebView cannot focus itself.
        var directNavEnabled = false;
        var directCurrent = null;
        var directCachedEls = null;
        var directCacheAt = 0;
        var directRing = null;

        function directInvalidateCache() {
            directCachedEls = null;
        }

        function hideDirectRing() {
            try {
                if (directRing) directRing.style.setProperty("display", "none", "important");
            } catch (e) {}
        }

        function ensureDirectRing() {
            try {
                if (directRing && directRing.parentNode) return directRing;
                directRing = document.createElement("div");
                directRing.id = "tvbro-direct-focus-ring";
                directRing.style.cssText =
                    "position:fixed !important;left:0 !important;top:0 !important;width:0 !important;" +
                    "height:0 !important;border:3px solid #ffb300 !important;border-radius:6px !important;" +
                    "box-shadow:0 0 0 4px rgba(255,179,0,.35),0 0 12px rgba(255,179,0,.8) !important;" +
                    "background:transparent !important;pointer-events:none !important;" +
                    "z-index:2147483647 !important;box-sizing:border-box !important;display:none !important;";
                (document.documentElement || document.body).appendChild(directRing);
                return directRing;
            } catch (e) {
                directRing = null;
                return null;
            }
        }

        function updateDirectRing() {
            var el = directCurrent && directCurrent.el;
            if (!el || !isElementConnected(el)) {
                hideDirectRing();
                return;
            }
            var r;
            try {
                r = el.getBoundingClientRect();
            } catch (e) {
                hideDirectRing();
                return;
            }
            var off = directFrameOffset(directCurrent.frames || []);
            if (!r || r.width < 1 || r.height < 1 || !off) {
                hideDirectRing();
                return;
            }
            var ring = ensureDirectRing();
            if (!ring) return;
            var left = off.x + r.left;
            var top = off.y + r.top;
            ring.style.setProperty("left", left + "px", "important");
            ring.style.setProperty("top", top + "px", "important");
            ring.style.setProperty("width", r.width + "px", "important");
            ring.style.setProperty("height", r.height + "px", "important");
            ring.style.setProperty("display", "block", "important");
        }

        function clearDirectFocus() {
            if (directCurrent && directCurrent.el) {
                try {
                    var el = directCurrent.el;
                    var doc = el.ownerDocument;
                    if (doc && doc.activeElement === el && typeof el.blur === "function") el.blur();
                } catch (e) {}
            }
            directCurrent = null;
            hideDirectRing();
            clearHighlight();
        }

        function activeElementOf(doc) {
            var active = null;
            try {
                active = doc.activeElement;
            } catch (e) {
                return null;
            }
            while (active && (active.tagName === "IFRAME" || active.tagName === "FRAME")) {
                try {
                    var childDoc = active.contentDocument;
                    if (!childDoc || !childDoc.activeElement) break;
                    active = childDoc.activeElement;
                } catch (e) {
                    break;
                }
            }
            return active;
        }

        function isEditingElement(el) {
            if (!el) return false;
            var tag = (el.tagName || "").toUpperCase();
            if (tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) return true;
            if (tag === "INPUT") {
                var type = (el.type || "text").toLowerCase();
                return type !== "button" && type !== "submit" && type !== "reset" &&
                    type !== "checkbox" && type !== "radio" && type !== "image";
            }
            return false;
        }

        function isNativeInteractive(el) {
            try {
                return !!(el.matches && el.matches(INTERACTIVE_SELECTOR));
            } catch (e) {
                return false;
            }
        }

        function isPointerElement(el, style) {
            return !!(style && style.cursor === "pointer");
        }

        function collectDirectCandidates(root, frames, added, out, depth) {
            if (!root || depth > 4) return;
            var doc = root.nodeType === 9 ? root : root.ownerDocument;
            var list;
            try {
                list = root.querySelectorAll("*");
            } catch (e) {
                return;
            }
            var vw = window.innerWidth || 1;
            var vh = window.innerHeight || 1;
            for (var i = 0; i < list.length; i++) {
                var el = list[i];
                var tag = (el.tagName || "").toUpperCase();
                if (tag === "HTML" || tag === "BODY" || tag === "HEAD" || tag === "SCRIPT" || tag === "STYLE" ||
                    tag === "META" || tag === "LINK" || tag === "TITLE" || tag === "BR" || tag === "HR" ||
                    tag === "IFRAME" || tag === "FRAME" || tag === "OPTION" || tag === "OPTGROUP" ||
                    tag === "SOURCE" || tag === "TRACK" || tag === "PATH" || tag === "DEFS" ||
                    tag === "LINE" || tag === "CIRCLE" || tag === "RECT" || tag === "POLYGON" ||
                    tag === "POLYLINE" || tag === "ELLIPSE" || tag === "G" || tag === "USE") continue;
                var style;
                try {
                    style = getComputedStyle(el);
                } catch (e) {
                    continue;
                }
                var native = isNativeInteractive(el);
                if (!native && !isPointerElement(el, style)) continue;
                // an element inside a clickable one is skipped, except native controls nested in it
                if (!native) {
                    var r = null;
                    try {
                        r = el.getBoundingClientRect();
                    } catch (e) {}
                    var blocked = false;
                    var p = el.parentElement;
                    while (p && p !== doc.body && p !== doc.documentElement) {
                        if (added.has(p)) {
                            var pr = null;
                            try {
                                pr = p.getBoundingClientRect();
                            } catch (e) {}
                            if (pr && r) {
                                // an icon or a span inside its control is the same target; controls laid out
                                // side by side inside a bar are separate targets
                                var sameSpot = Math.abs((r.left + r.width / 2) - (pr.left + pr.width / 2)) <
                                        Math.max(pr.width * 0.25, 6) &&
                                    Math.abs((r.top + r.height / 2) - (pr.top + pr.height / 2)) <
                                        Math.max(pr.height * 0.25, 6);
                                if (pr.width * pr.height > vw * vh * 0.05 || sameSpot) {
                                    blocked = true;
                                    break;
                                }
                            } else {
                                blocked = true;
                                break;
                            }
                        }
                        p = p.parentElement;
                    }
                    if (blocked) continue;
                    // a wide bar with pointer cursor is a container of controls, not one control:
                    // keep it out and let its controls be the targets
                    if (r && (r.width > vw * 0.5 || r.height > vh * 0.5 || r.width * r.height > vw * vh * 0.15)) {
                        continue;
                    }
                    added.add(el);
                } else {
                    added.add(el);
                }
                out.push({ el: el, doc: doc, frames: frames });
            }
            var frameList;
            try {
                frameList = root.querySelectorAll("iframe,frame");
            } catch (e) {
                return;
            }
            for (var f = 0; f < frameList.length; f++) {
                var frame = frameList[f];
                var childDoc = null;
                try {
                    childDoc = frame.contentDocument;
                } catch (e) {
                    continue;
                }
                if (!childDoc) continue;
                bindDirectKeys(childDoc);
                collectDirectCandidates(childDoc, frames.concat([frame]), added, out, depth + 1);
            }
        }

        function getDirectCandidates() {
            var now = Date.now();
            if (directCachedEls && now - directCacheAt < 2000) return directCachedEls;
            var out = [];
            collectDirectCandidates(document, [], new Set(), out, 0);
            directCachedEls = out;
            directCacheAt = now;
            return out;
        }

        function directFrameOffset(frames) {
            var x = 0;
            var y = 0;
            for (var i = 0; i < frames.length; i++) {
                var frame = frames[i];
                var r;
                try {
                    r = frame.getBoundingClientRect();
                } catch (e) {
                    return null;
                }
                x += r.left + (frame.clientLeft || 0);
                y += r.top + (frame.clientTop || 0);
            }
            return { x: x, y: y };
        }

        function isElementConnected(el) {
            if (!el) return false;
            try {
                var doc = el.ownerDocument;
                return !doc || !doc.contains || doc.contains(el);
            } catch (e) {
                return false;
            }
        }

        function directContains(parent, node) {
            var n = node;
            while (n) {
                if (n === parent) return true;
                n = n.parentNode || n.host || null;
            }
            return false;
        }

        function directVisibleRect(c) {
            var el = c.el;
            if (!isElementConnected(el)) return null;
            var r;
            try {
                r = el.getBoundingClientRect();
            } catch (e) {
                return null;
            }
            if (!r || r.width < 2 || r.height < 2) return null;
            var off = directFrameOffset(c.frames);
            if (!off) return null;
            var left = off.x + r.left;
            var top = off.y + r.top;
            var right = left + r.width;
            var bottom = top + r.height;
            var vv = window.visualViewport;
            var vLeft = vv ? vv.offsetLeft : 0;
            var vTop = vv ? vv.offsetTop : 0;
            var vw = vv ? vv.width : window.innerWidth;
            var vh = vv ? vv.height : window.innerHeight;
            if (!vw || !vh) return null;
            // a backdrop or a surface that covers nearly everything is not a focus point
            if (r.width * r.height > vw * vh * 0.75) return null;
            var clipLeft = Math.max(left, vLeft);
            var clipTop = Math.max(top, vTop);
            var clipRight = Math.min(right, vLeft + vw);
            var clipBottom = Math.min(bottom, vTop + vh);
            var visibleW = clipRight - clipLeft;
            var visibleH = clipBottom - clipTop;
            // a tiny sliver at the edge is not a focus point
            if (visibleW < Math.min(r.width, 8) || visibleH < Math.min(r.height, 8)) return null;
            if (visibleW * visibleH < r.width * r.height * 0.25) return null;
            var style;
            try {
                style = getComputedStyle(el);
            } catch (e) {
                return null;
            }
            if (!style || style.display === "none" || style.visibility === "hidden" ||
                style.visibility === "collapse" || parseFloat(style.opacity) === 0) return null;
            if (el.disabled || el.inert) return null;
            if (el.getAttribute && (el.getAttribute("aria-hidden") === "true" ||
                el.getAttribute("aria-disabled") === "true")) return null;
            if (style.pointerEvents === "none") return null;
            if (typeof el.checkVisibility === "function") {
                try {
                    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
                } catch (e) {}
            }
            // the point must really belong to the element: not covered by a dialog, an ad or a clipped container
            try {
                var hitDoc = c.doc || el.ownerDocument;
                if (hitDoc && hitDoc.elementFromPoint) {
                    var localX = (clipLeft + clipRight) / 2 - off.x;
                    var localY = (clipTop + clipBottom) / 2 - off.y;
                    var hit = hitDoc.elementFromPoint(localX, localY);
                    while (hit && hit.shadowRoot) {
                        var inner = null;
                        try {
                            inner = hit.shadowRoot.elementFromPoint(localX, localY);
                        } catch (e) {}
                        if (!inner || inner === hit) break;
                        hit = inner;
                    }
                    if (hit && hit !== el && !directContains(el, hit)) return null;
                }
            } catch (e) {}
            return {
                el: el, doc: c.doc, frames: c.frames,
                left: left, top: top, right: right, bottom: bottom,
                visibleLeft: clipLeft, visibleTop: clipTop, visibleRight: clipRight, visibleBottom: clipBottom
            };
        }

        function moveDirectFocus(dx, dy) {
            var cur = directCurrent && directCurrent.el;
            if (cur && !isElementConnected(cur)) {
                clearDirectFocus();
                cur = null;
            }
            var vv = window.visualViewport;
            var vLeft = vv ? vv.offsetLeft : 0;
            var vTop = vv ? vv.offsetTop : 0;
            var vw = vv ? vv.width : window.innerWidth;
            var vh = vv ? vv.height : window.innerHeight;
            if (!vw || !vh) return false;
            var originX = vLeft + vw / 2;
            var originY = vTop + vh / 2;
            if (cur) {
                var curVis = directVisibleRect({ el: cur, doc: cur.ownerDocument, frames: directCurrent.frames || [] });
                if (!curVis) {
                    clearDirectFocus();
                    cur = null;
                } else {
                    originX = (curVis.visibleLeft + curVis.visibleRight) / 2;
                    originY = (curVis.visibleTop + curVis.visibleBottom) / 2;
                }
            }
            var list = getDirectCandidates();
            var best = null;
            var bestScore = Infinity;
            var bestArea = Infinity;
            for (var i = 0; i < list.length; i++) {
                var c = list[i];
                // the focused element and the clickable containers around it are not targets
                if (cur && (c.el === cur || (c.el.contains && c.el.contains(cur)))) continue;
                var vis = directVisibleRect(c);
                if (!vis) continue;
                var cx = (vis.visibleLeft + vis.visibleRight) / 2;
                var cy = (vis.visibleTop + vis.visibleBottom) / 2;
                var vx = cx - originX;
                var vy = cy - originY;
                var along = vx * dx + vy * dy;
                if (along <= 1) continue;
                var perp = Math.abs(vx * -dy + vy * dx);
                var score = along + perp * 2.5;
                var area = (vis.visibleRight - vis.visibleLeft) * (vis.visibleBottom - vis.visibleTop);
                if (score < bestScore - 0.5 || (Math.abs(score - bestScore) <= 0.5 && area < bestArea)) {
                    bestScore = score;
                    bestArea = area;
                    best = { el: c.el, frames: c.frames, vis: vis };
                }
            }
            if (!best) return false;
            if (cur) {
                try {
                    var oldDoc = cur.ownerDocument;
                    if (oldDoc && oldDoc.activeElement === cur && typeof cur.blur === "function") cur.blur();
                } catch (e) {}
            }
            directCurrent = { el: best.el, frames: best.frames };
            try {
                if (typeof best.el.focus === "function") {
                    try {
                        best.el.focus({ preventScroll: true });
                    } catch (e) {
                        best.el.focus();
                    }
                }
            } catch (e) {}
            // keep the focused control fully in view
            try {
                var full = best.el.getBoundingClientRect();
                if (full && best.vis &&
                    (best.vis.visibleLeft > full.left + 1 || best.vis.visibleRight < full.right - 1 ||
                        best.vis.visibleTop > full.top + 1 || best.vis.visibleBottom < full.bottom - 1)) {
                    try {
                        best.el.scrollIntoView({ block: "nearest", inline: "nearest" });
                    } catch (e) {
                        best.el.scrollIntoView(false);
                    }
                }
            } catch (e) {}
            updateDirectRing();
            return true;
        }

        function scrollDirectBy(dx, dy) {
            var el = directCurrent && directCurrent.el;
            var ownerDoc = (el && el.ownerDocument) || document;
            var win = (ownerDoc && ownerDoc.defaultView) || window;
            var scrolled = false;
            var node = el ? el.parentElement : null;
            while (node && node !== ownerDoc.body && node !== ownerDoc.documentElement) {
                try {
                    var style = win.getComputedStyle(node);
                    if (dy !== 0 && (style.overflowY === "auto" || style.overflowY === "scroll" ||
                        style.overflowY === "overlay") && node.scrollHeight > node.clientHeight + 4) {
                        var beforeY = node.scrollTop;
                        node.scrollTop += dy * Math.max(40, node.clientHeight * 0.25);
                        if (node.scrollTop !== beforeY) {
                            scrolled = true;
                            break;
                        }
                    }
                    if (dx !== 0 && (style.overflowX === "auto" || style.overflowX === "scroll" ||
                        style.overflowX === "overlay") && node.scrollWidth > node.clientWidth + 4) {
                        var beforeX = node.scrollLeft;
                        node.scrollLeft += dx * Math.max(40, node.clientWidth * 0.25);
                        if (node.scrollLeft !== beforeX) {
                            scrolled = true;
                            break;
                        }
                    }
                } catch (e) {}
                node = node.parentElement;
            }
            if (!scrolled) {
                try {
                    win.scrollBy(
                        dx * Math.max(40, win.innerWidth * 0.12),
                        dy * Math.max(40, win.innerHeight * 0.15)
                    );
                } catch (e) {}
            }
            var cur = directCurrent && directCurrent.el;
            if (cur) {
                var curVis = directVisibleRect({ el: cur, doc: cur.ownerDocument, frames: directCurrent.frames || [] });
                if (!curVis) {
                    clearDirectFocus();
                    return;
                }
            }
            updateDirectRing();
        }

        function clickDirectElement(el, doc) {
            var target = el;
            try {
                var r = el.getBoundingClientRect();
                var x = r.left + r.width / 2;
                var y = r.top + r.height / 2;
                var hit = doc && doc.elementFromPoint ? doc.elementFromPoint(x, y) : null;
                while (hit && hit.shadowRoot) {
                    var inner = null;
                    try {
                        inner = hit.shadowRoot.elementFromPoint(x, y);
                    } catch (e) {}
                    if (!inner || inner === hit) break;
                    hit = inner;
                }
                if (hit && (hit === el || directContains(el, hit))) target = hit;
            } catch (e) {}
            try {
                if (typeof target.click === "function") {
                    target.click();
                    return true;
                }
            } catch (e) {}
            try {
                var rect = target.getBoundingClientRect();
                var init = {
                    bubbles: true, cancelable: true, composed: true, view: window,
                    clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
                };
                var MouseEventCtor = window.MouseEvent || MouseEvent;
                target.dispatchEvent(new MouseEventCtor("click", init));
                return true;
            } catch (e) {
                return false;
            }
        }

        function activateDirectFocus() {
            if (!directCurrent || !directCurrent.el || !isElementConnected(directCurrent.el)) {
                clearDirectFocus();
                return false;
            }
            return clickDirectElement(directCurrent.el, directCurrent.el.ownerDocument);
        }

        function bindDirectKeys(doc) {
            try {
                if (!doc || doc.__tvbroDirectKeysBound) return;
                doc.__tvbroDirectKeysBound = true;
                doc.addEventListener("keydown", function (e) {
                    if (!directNavEnabled) return;
                    if (e.altKey || e.ctrlKey || e.metaKey) return;
                    var ownerDoc = (e.target && e.target.ownerDocument) || doc;
                    var active = activeElementOf(ownerDoc);
                    if (isEditingElement(active)) return;
                    var key = e.key;
                    var code = e.keyCode || e.which;
                    var dx = 0;
                    var dy = 0;
                    if (key === "ArrowLeft" || code === 37) dx = -1;
                    else if (key === "ArrowRight" || code === 39) dx = 1;
                    else if (key === "ArrowUp" || code === 38) dy = -1;
                    else if (key === "ArrowDown" || code === 40) dy = 1;
                    if (dx !== 0 || dy !== 0) {
                        if (moveDirectFocus(dx, dy)) {
                            e.preventDefault();
                            e.stopPropagation();
                            return;
                        }
                        // a focused control stays focused while the page scrolls, so the WebView's own
                        // focus navigation never takes over and jumps somewhere else
                        if (directCurrent) {
                            scrollDirectBy(dx, dy);
                            e.preventDefault();
                            e.stopPropagation();
                        }
                        return;
                    }
                    if (key === "Enter" || code === 13 || code === 23) {
                        if (activateDirectFocus()) {
                            e.preventDefault();
                            e.stopPropagation();
                        }
                    }
                }, true);
            } catch (e) {}
        }

        bindDirectKeys(document);
        try {
            if (window.MutationObserver && document.documentElement) {
                new MutationObserver(directInvalidateCache).observe(document.documentElement, {
                    childList: true, subtree: true
                });
            }
            document.addEventListener("mousedown", function () {
                if (directNavEnabled) clearDirectFocus();
            }, true);
            document.addEventListener("touchstart", function () {
                if (directNavEnabled) clearDirectFocus();
            }, true);
            window.addEventListener("scroll", function () {
                if (directCurrent) updateDirectRing();
            }, true);
            window.addEventListener("resize", function () {
                if (directCurrent) updateDirectRing();
            }, true);
            if (window.visualViewport) {
                window.visualViewport.addEventListener("scroll", function () {
                    if (directCurrent) updateDirectRing();
                });
                window.visualViewport.addEventListener("resize", function () {
                    if (directCurrent) updateDirectRing();
                });
            }
        } catch (e) {}

        // The page's own fullscreen / exit-fullscreen button: returns its center as view fractions so the
        // app can tap it with a real touch (which gives the page user activation for requestFullscreen()).
        window.tvBroFindFullscreenButton = function () {
            try {
                var vw = window.innerWidth || 1;
                var vh = window.innerHeight || 1;
                var FULL_RE = /(full[\s_-]?screen|fullscreen|全屏)/i;
                var EXIT_RE = /(exit|leave|quit|退出|取消|还原)/i;
                function fullscreenElementIn(doc, depth) {
                    if (!doc || depth > 4) return null;
                    try {
                        var fe = doc.fullscreenElement || doc.webkitFullscreenElement;
                        if (fe) return fe;
                        var frames = doc.querySelectorAll("iframe,frame");
                        for (var i = 0; i < frames.length; i++) {
                            try {
                                var child = frames[i].contentDocument;
                                if (child) {
                                    var found = fullscreenElementIn(child, depth + 1);
                                    if (found) return found;
                                }
                            } catch (e) {}
                        }
                    } catch (e) {}
                    return null;
                }
                function labelOf(el) {
                    var parts = [];
                    try {
                        var names = ["aria-label", "title", "data-title", "data-tooltip", "data-original-title",
                            "data-action", "data-name", "alt", "id", "class"];
                        for (var i = 0; i < names.length; i++) {
                            var v = el.getAttribute && el.getAttribute(names[i]);
                            if (v) parts.push(v);
                        }
                    } catch (e) {}
                    return parts.join(" ");
                }
                var fsEl = fullscreenElementIn(document, 0);
                var candidates = [];
                var bestVideo = null;
                var bestVideoArea = 0;
                function scan(root, frames, depth) {
                    if (!root || depth > 4) return;
                    var list;
                    try {
                        list = root.querySelectorAll("*");
                    } catch (e) {
                        return;
                    }
                    for (var i = 0; i < list.length; i++) {
                        var el = list[i];
                        var tag = (el.tagName || "").toUpperCase();
                        if (tag === "VIDEO") {
                            try {
                                var vr = el.getBoundingClientRect();
                                var area = Math.min(vr.width, vw) * Math.min(vr.height, vh);
                                if (area > bestVideoArea && vr.width > 20 && vr.height > 20) {
                                    bestVideoArea = area;
                                    bestVideo = { el: el, frames: frames };
                                }
                            } catch (e) {}
                            continue;
                        }
                        if (tag === "SCRIPT" || tag === "STYLE" || tag === "META" || tag === "LINK" ||
                            tag === "HEAD" || tag === "HTML" || tag === "BODY" || tag === "BR") continue;
                        var label = labelOf(el);
                        if (!FULL_RE.test(label)) continue;
                        var r;
                        try {
                            r = el.getBoundingClientRect();
                        } catch (e) {
                            continue;
                        }
                        if (!r || r.width < 4 || r.height < 4) continue;
                        if (r.width * r.height > vw * vh * 0.25) continue;
                        var off = directFrameOffset(frames);
                        if (!off) continue;
                        var cx = off.x + r.left + r.width / 2;
                        var cy = off.y + r.top + r.height / 2;
                        var vv = window.visualViewport;
                        var vLeft = vv ? vv.offsetLeft : 0;
                        var vTop = vv ? vv.offsetTop : 0;
                        var vvw = vv ? vv.width : vw;
                        var vvh = vv ? vv.height : vh;
                        if (cx < vLeft || cx > vLeft + vvw || cy < vTop || cy > vTop + vvh) continue;
                        var style;
                        try {
                            style = getComputedStyle(el);
                        } catch (e) {
                            continue;
                        }
                        if (!style || style.display === "none" || style.visibility === "hidden" ||
                            parseFloat(style.opacity) < 0.1) continue;
                        try {
                            var hitDoc = root.nodeType === 9 ? root : el.ownerDocument;
                            if (hitDoc && hitDoc.elementFromPoint) {
                                var lx = cx - off.x;
                                var ly = cy - off.y;
                                var hit = hitDoc.elementFromPoint(lx, ly);
                                while (hit && hit.shadowRoot) {
                                    var inner = null;
                                    try {
                                        inner = hit.shadowRoot.elementFromPoint(lx, ly);
                                    } catch (e) {}
                                    if (!inner || inner === hit) break;
                                    hit = inner;
                                }
                                if (hit && !directContains(el, hit) && !directContains(hit, el)) continue;
                            }
                        } catch (e) {}
                        candidates.push({
                            el: el, frames: frames, cx: cx, cy: cy,
                            area: r.width * r.height, exit: EXIT_RE.test(label)
                        });
                    }
                    var frameList;
                    try {
                        frameList = root.querySelectorAll("iframe,frame");
                    } catch (e) {
                        return;
                    }
                    for (var f = 0; f < frameList.length; f++) {
                        var childDoc = null;
                        try {
                            childDoc = frameList[f].contentDocument;
                        } catch (e) {
                            continue;
                        }
                        if (childDoc) scan(childDoc, frames.concat([frameList[f]]), depth + 1);
                    }
                }
                scan(document, [], 0);
                if (!candidates.length) {
                    if (fsEl) {
                        try {
                            var fsDoc = fsEl.ownerDocument;
                            if (fsDoc && fsDoc.exitFullscreen) {
                                fsDoc.exitFullscreen();
                                return { exited: true };
                            }
                            if (fsDoc && fsDoc.webkitExitFullscreen) {
                                fsDoc.webkitExitFullscreen();
                                return { exited: true };
                            }
                        } catch (e) {}
                    }
                    return { found: false };
                }
                var videoRect = null;
                if (bestVideo) {
                    try {
                        var vfr = bestVideo.el.getBoundingClientRect();
                        var voff = directFrameOffset(bestVideo.frames);
                        if (voff) {
                            videoRect = {
                                left: voff.x + vfr.left, top: voff.y + vfr.top,
                                right: voff.x + vfr.right, bottom: voff.y + vfr.bottom
                            };
                        }
                    } catch (e) {}
                }
                var videoFullscreen = false;
                if (videoRect) {
                    var varea = (videoRect.right - videoRect.left) * (videoRect.bottom - videoRect.top);
                    videoFullscreen = varea > vw * vh * 0.6;
                }
                var wantExit = !!fsEl || videoFullscreen;
                var best = null;
                var bestScore = Infinity;
                for (var c = 0; c < candidates.length; c++) {
                    var cand = candidates[c];
                    var score = 0;
                    if (wantExit && cand.exit) score -= 5000;
                    if (!wantExit && !cand.exit) score -= 200;
                    if (videoRect) {
                        var inside = cand.cx >= videoRect.left - 20 && cand.cx <= videoRect.right + 20 &&
                            cand.cy >= videoRect.top - 20 && cand.cy <= videoRect.bottom + 20;
                        if (inside) score -= 2000;
                        var dx = cand.cx - videoRect.right;
                        var dy = cand.cy - videoRect.bottom;
                        score += Math.sqrt(dx * dx + dy * dy);
                    } else {
                        var vdx = cand.cx - vw;
                        var vdy = cand.cy - vh;
                        score += Math.sqrt(vdx * vdx + vdy * vdy) * 0.5;
                    }
                    score += Math.min(cand.area, 5000) * 0.01;
                    if (score < bestScore) {
                        bestScore = score;
                        best = cand;
                    }
                }
                if (!best) return { found: false };
                var fx = Math.max(0, Math.min(1, best.cx / vw));
                var fy = Math.max(0, Math.min(1, best.cy / vh));
                return { found: true, fx: fx, fy: fy, exit: !!best.exit };
            } catch (e) {
                return { found: false };
            }
        };

        window.tvBroSetNavigationMode = function (enabled) {
            directNavEnabled = !!enabled;
            directInvalidateCache();
            clearDirectFocus();
        };
    })();
}
