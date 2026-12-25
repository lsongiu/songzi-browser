package com.phlox.tvwebbrowser.webengine.webview

import android.content.Context
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.Charset
import java.util.zip.GZIPInputStream
import java.util.zip.InflaterInputStream

/**
 * 爱奇艺、腾讯视频网页版（播放页）会用 ResizeObserver、Array.prototype.flat、Promise.allSettled、
 * AbortController 等较新的 API，在旧版 Android WebView 上会因缺少这些 API 黑屏或卡在广告后。
 * `site_compat.js` 在文档开始时为爱奇艺和腾讯视频播放域名补齐这些 API（已存在时不改动），
 * 避免影响其他站点。
 *
 * WebView 不支持 DOCUMENT_START_SCRIPT（< 83）时，onPageStarted 注入可能晚于页面内联脚本执行，
 * 因此在拦截到播放页主文档时先取出 HTML，在 <head> 开头插入补丁脚本再交给 WebView。
 */
internal class WebViewSiteCompat(private val webView: WebView) {
    private val documentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

    init {
        if (documentStart) {
            WebViewCompat.addDocumentStartJavaScript(webView, script(webView.context), setOf("*"))
        }
    }

    fun onPageStarted() {
        if (!documentStart) webView.evaluateJavascript(script(webView.context), null)
    }

    fun onPageCommitVisible() {
        if (!documentStart) webView.evaluateJavascript(script(webView.context), null)
    }

    fun onPageFinished() {
        if (!documentStart) webView.evaluateJavascript(script(webView.context), null)
    }

    /**
     * 旧 WebView 的播放页主文档代理：仅处理爱奇艺 /v_ 播放页的 GET 主框架请求，其它请求返回 null 走原流程。
     * 任何异常都返回 null，让 WebView 按原方式加载。
     */
    fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (documentStart) return null
        if (!request.method.equals("GET", ignoreCase = true)) return null
        val uri = request.url
        if (uri.scheme != "http" && uri.scheme != "https") return null
        if (!isCompatHost(uri.host) || !isCompatPath(uri.host, uri.path)) return null
        // 不依赖 isForMainFrame：部分旧 WebView 在重定向/历史回退时会对主文档返回 false
        return try {
            fetchAndInject(view, request)
        } catch (t: Throwable) {
            Log.w(TAG, "inject compat failed for $uri: ${t.message}")
            null
        }
    }

    private fun fetchAndInject(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url.toString()
        val connection = URL(url).openConnection() as? HttpURLConnection ?: return null
        try {
            connection.connectTimeout = 15000
            connection.readTimeout = 20000
            connection.instanceFollowRedirects = true
            connection.requestMethod = "GET"
            val requestHeaders = request.requestHeaders ?: emptyMap()
            val userAgent = requestHeaders["User-Agent"]?.takeIf { it.isNotBlank() } ?: LEGACY_CHROME_UA
            connection.setRequestProperty("User-Agent", userAgent)
            connection.setRequestProperty("Accept", requestHeaders["Accept"]
                ?: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
            connection.setRequestProperty("Accept-Language", requestHeaders["Accept-Language"]
                ?: "zh-CN,zh;q=0.9,en;q=0.8")
            requestHeaders["Referer"]?.let { connection.setRequestProperty("Referer", it) }
            connection.setRequestProperty("Accept-Encoding", "identity")
            val cookieManager = runCatching { CookieManager.getInstance() }.getOrNull()
            val cookies = runCatching { cookieManager?.getCookie(url) }.getOrNull()
            if (!cookies.isNullOrEmpty()) connection.setRequestProperty("Cookie", cookies)

            val code = connection.responseCode
            if (code !in 200..299) {
                Log.w(TAG, "skip compat inject, HTTP $code for $url")
                return null
            }
            val contentEncoding = connection.contentEncoding ?: ""
            if (contentEncoding.isNotEmpty() &&
                !contentEncoding.equals("identity", ignoreCase = true) &&
                !contentEncoding.equals("gzip", ignoreCase = true) &&
                !contentEncoding.equals("deflate", ignoreCase = true)) {
                Log.w(TAG, "skip compat inject, content-encoding=$contentEncoding for $url")
                return null
            }
            val contentType = connection.contentType ?: "text/html"
            if (!contentType.contains("html", ignoreCase = true)) {
                Log.w(TAG, "skip compat inject, content-type=$contentType for $url")
                return null
            }

            val finalUrl = connection.url?.toString()
            val cookieUrl = finalUrl ?: url
            var cookieChanged = false
            if (cookieManager != null) {
                connection.headerFields?.forEach { (name, values) ->
                    if (name != null && name.equals("Set-Cookie", ignoreCase = true) && values != null) {
                        values.forEach { value ->
                            runCatching { cookieManager.setCookie(cookieUrl, value) }
                            cookieChanged = true
                        }
                    }
                }
                if (cookieChanged) runCatching { cookieManager.flush() }
            }

            val charset = charsetOf(contentType)
            val input = when {
                contentEncoding.equals("gzip", ignoreCase = true) -> GZIPInputStream(connection.inputStream)
                contentEncoding.equals("deflate", ignoreCase = true) -> InflaterInputStream(connection.inputStream)
                else -> connection.inputStream
            }
            var html = input.use { String(it.readBytes(), charset) }
            // 腾讯播放页同时提供 module 和 nomodule 两套 bundle。Chrome 61-63 支持 module 但解析不了
            // 现代 bundle 里的 import.meta 等语法，会直接停在骨架屏，因此旧 WebView 强制走 legacy bundle。
            if (isTencentVideoHost(request.url.host)) {
                html = forceLegacyBundle(html)
            }
            val patch = script(view.context).replace("</script", "<\\/script", ignoreCase = true)
            val base = if (finalUrl != null && finalUrl != url) {
                "<base href=\"" + escapeHtml(finalUrl) + "\">"
            } else ""
            val injected = injectIntoHtml(html, "<script data-tvbro-compat>$patch</script>$base")
            val mimeType = contentType.substringBefore(';').trim().ifEmpty { "text/html" }
            val responseHeaders = HashMap<String, String>()
            responseHeaders["Content-Type"] = contentType
            Log.d(TAG, "injected compat into $url (${html.length} -> ${injected.length} chars)")
            return WebResourceResponse(
                mimeType,
                charset.name(),
                code,
                connection.responseMessage ?: "OK",
                responseHeaders,
                ByteArrayInputStream(injected.toByteArray(charset))
            )
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        private const val TAG = "WebViewSiteCompat"
        private const val LEGACY_CHROME_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/70.0.0.0 Safari/537.36"
        private val HEAD_TAG = Regex("<head(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
        private val HTML_TAG = Regex("<html(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
        private val CHARSET_NAME = Regex("charset\\s*=\\s*([^;\\s]+)", RegexOption.IGNORE_CASE)
        private val MODULE_SCRIPT_TAG = Regex(
            "<script([^>]*)\\btype\\s*=\\s*[\"']?module[\"']?([^>]*)>", RegexOption.IGNORE_CASE)
        private val NOMODULE_SCRIPT_TAG = Regex(
            "<script([^>]*)\\bnomodule\\b([^>]*)>", RegexOption.IGNORE_CASE)

        private fun forceLegacyBundle(html: String): String {
            var out = MODULE_SCRIPT_TAG.replace(html) { match ->
                "<script" + match.groupValues[1] +
                    "type=\"application/x-tvbro-disabled\"" + match.groupValues[2] + ">"
            }
            out = NOMODULE_SCRIPT_TAG.replace(out) { match ->
                "<script" + match.groupValues[1] + match.groupValues[2] + ">"
            }
            return out
        }
        private var script: String? = null

        private fun script(context: Context): String = script
            ?: context.assets.open("site_compat.js").bufferedReader().use { it.readText() }.also { script = it }

        private fun isCompatHost(host: String?): Boolean = isIqiyiHost(host) || isTencentVideoHost(host)

        private fun isIqiyiHost(host: String?): Boolean {
            val name = host?.lowercase() ?: return false
            return name == "iqiyi.com" || name.endsWith(".iqiyi.com") ||
                name == "qiyi.com" || name.endsWith(".qiyi.com")
        }

        private fun isTencentVideoHost(host: String?): Boolean {
            val name = host?.lowercase() ?: return false
            return name == "v.qq.com" || name == "m.v.qq.com" ||
                name == "film.qq.com" || name == "m.film.qq.com"
        }

        private fun isCompatPath(host: String?, path: String?): Boolean {
            if (isIqiyiHost(host)) return path != null && path.startsWith("/v_")
            if (isTencentVideoHost(host)) {
                val p = path ?: return false
                return p.startsWith("/x/") || p.startsWith("/v/") ||
                    p.startsWith("/cover/") || p.startsWith("/play/")
            }
            return false
        }

        private fun injectIntoHtml(html: String, snippet: String): String {
            val head = HEAD_TAG.find(html)
            if (head != null) {
                val index = head.range.last + 1
                return html.substring(0, index) + snippet + html.substring(index)
            }
            val htmlTag = HTML_TAG.find(html)
            if (htmlTag != null) {
                val index = htmlTag.range.last + 1
                return html.substring(0, index) + snippet + html.substring(index)
            }
            return snippet + html
        }

        private fun charsetOf(contentType: String): Charset {
            val name = CHARSET_NAME.find(contentType)?.groupValues?.get(1)?.trim('"', '\'')
            return try {
                if (name.isNullOrEmpty()) Charsets.UTF_8 else Charset.forName(name)
            } catch (e: Exception) {
                Charsets.UTF_8
            }
        }

        private fun escapeHtml(value: String): String = value
            .replace("&", "&amp;")
            .replace("\"", "&quot;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
    }
}
