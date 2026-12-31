package com.phlox.tvwebbrowser.webengine.webview

import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.Charset

/**
 * 首页 TV 简化页的同源接口代理。
 *
 * 本地页面地址为 https://tvbro.phlox.dev/appcontent/home/xxx.html，脚本请求同目录下的 `api?u=...`
 * 会被这里拦截，由原生层带上合适的 UA / Referer 去请求目标站点，再把结果原样返回给页面，
 * 从而绕过旧 WebView 的跨域限制以及部分站点对 Referer/UA 的校验。
 */
object HomePageApiProxy {
    private const val TAG = "HomePageApiProxy"
    private const val MAX_BYTES = 4 * 1024 * 1024

    private const val UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    private const val UA_MOBILE = "Mozilla/5.0 (Linux; Android 9; Pixel) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    private const val UA_LEGACY = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/70.0.0.0 Safari/537.36"

    private val ALLOWED_HOSTS = listOf(
        "api.bilibili.com",
        "v.qq.com", "node.video.qq.com", "pbaccess.video.qq.com", "vd6.l.qq.com",
        "movie.douban.com", "m.douban.com",
        "pcweb.api.mgtv.com", "dc.bz.mgtv.com", "mobileso.bz.mgtv.com", "mobile.api.mgtv.com",
        "search.youku.com", "m.youku.com", "v.youku.com", "www.youku.com",
        "capi.yangshipin.cn", "sapi.yangshipin.cn", "s.yangshipin.cn",
        "www.ixigua.com", "m.ixigua.com", "api.ixigua.com"
    )

    private var bilibiliCookie: String? = null

    fun handle(request: WebResourceRequest): WebResourceResponse? {
        val uri = request.url
        val target = uri.getQueryParameter("u")?.trim().orEmpty()
        val cookieDomain = uri.getQueryParameter("ck")?.trim()?.lowercase().orEmpty()
        if (target.isEmpty()) {
            if (cookieDomain.isNotEmpty()) {
                val referer = request.requestHeaders?.get("Referer")?.lowercase().orEmpty()
                if (!isLocalHomeReferer(referer)) return error(403, "cookie host not allowed")
                return cookieResponse(cookieDomain)
            }
            return error(400, "missing u")
        }
        val parsed = try {
            URL(target)
        } catch (e: Exception) {
            return error(400, "invalid u")
        }
        if (parsed.protocol != "http" && parsed.protocol != "https") return error(400, "invalid scheme")
        val host = parsed.host?.lowercase().orEmpty()
        if (!isAllowedHost(host)) return error(403, "host not allowed: $host")

        val referer = uri.getQueryParameter("r")?.takeIf { it.isNotBlank() } ?: defaultReferer(host)
        val uaParam = uri.getQueryParameter("ua")?.lowercase().orEmpty()
        val userAgent = when (uaParam) {
            "m", "mobile" -> UA_MOBILE
            "l", "legacy" -> UA_LEGACY
            else -> UA_DESKTOP
        }
        val body = uri.getQueryParameter("b")

        var connection: HttpURLConnection? = null
        try {
            connection = (parsed.openConnection() as? HttpURLConnection)
                ?: return error(502, "unsupported connection")
            connection.connectTimeout = 12000
            connection.readTimeout = 20000
            connection.instanceFollowRedirects = true
            connection.setRequestProperty("User-Agent", userAgent)
            connection.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8")
            connection.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (referer.isNotEmpty()) connection.setRequestProperty("Referer", referer)

            val cookies = StringBuilder()
            if (host == "api.bilibili.com") {
                val bili = bilibiliCookie()
                if (bili.isNotEmpty()) cookies.append(bili)
            }
            val webCookies = runCatching {
                CookieManager.getInstance().getCookie(target)
            }.getOrNull()
            if (!webCookies.isNullOrEmpty()) {
                if (cookies.isNotEmpty()) cookies.append("; ")
                cookies.append(webCookies)
            }
            if (cookies.isNotEmpty()) connection.setRequestProperty("Cookie", cookies.toString())

            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            } else {
                connection.requestMethod = "GET"
            }

            val code = connection.responseCode
            val reason = connection.responseMessage ?: "OK"
            val contentType = connection.contentType ?: "application/json; charset=utf-8"
            val mime = contentType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
            val charset = charsetOf(contentType)
            val stream = if (code in 200..299) connection.inputStream else (connection.errorStream ?: connection.inputStream)
            val bytes = stream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_BYTES) break
                    out.write(buffer, 0, read)
                }
                out.toByteArray()
            }
            val headers = HashMap<String, String>()
            headers["Access-Control-Allow-Origin"] = "*"
            headers["Cache-Control"] = "no-store"
            headers["Content-Type"] = contentType
            Log.d(TAG, "proxy ${request.method} $target -> HTTP $code (${bytes.size} bytes)")
            return WebResourceResponse(
                mime,
                charset.name(),
                code,
                reason,
                headers,
                ByteArrayInputStream(bytes)
            )
        } catch (t: Throwable) {
            Log.w(TAG, "proxy failed for $target: ${t.message}")
            return error(502, "proxy failed: ${t.message}")
        } finally {
            connection?.disconnect()
        }
    }

    private fun cookieResponse(domain: String): WebResourceResponse {
        if (domain != "v.qq.com") return error(403, "cookie host not allowed: $domain")
        val cookies = runCatching {
            CookieManager.getInstance().getCookie("https://$domain/")
        }.getOrNull().orEmpty()
        val body = "{\"cookies\":" + org.json.JSONObject.quote(cookies) + "}"
        val headers = HashMap<String, String>()
        headers["Content-Type"] = "application/json; charset=utf-8"
        headers["Access-Control-Allow-Origin"] = "*"
        headers["Cache-Control"] = "no-store"
        return WebResourceResponse(
            "application/json",
            "utf-8",
            200,
            "OK",
            headers,
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )
    }

    private fun bilibiliCookie(): String {
        bilibiliCookie?.let { return it }
        synchronized(this) {
            bilibiliCookie?.let { return it }
            var conn: HttpURLConnection? = null
            try {
                conn = URL("https://api.bilibili.com/x/frontend/finger/spi").openConnection() as HttpURLConnection
                conn.connectTimeout = 8000
                conn.readTimeout = 10000
                conn.setRequestProperty("User-Agent", UA_DESKTOP)
                conn.setRequestProperty("Referer", "https://www.bilibili.com/")
                val text = conn.inputStream.use { String(it.readBytes(), Charsets.UTF_8) }
                val b3 = Regex("\"b_3\"\\s*:\\s*\"([^\"]+)\"").find(text)?.groupValues?.get(1)
                val b4 = Regex("\"b_4\"\\s*:\\s*\"([^\"]+)\"").find(text)?.groupValues?.get(1)
                if (!b3.isNullOrEmpty()) {
                    val cookie = buildString {
                        append("buvid3=").append(b3)
                        if (!b4.isNullOrEmpty()) append("; buvid4=").append(b4)
                    }
                    bilibiliCookie = cookie
                    return cookie
                }
            } catch (t: Throwable) {
                Log.w(TAG, "bilibili cookie failed: ${t.message}")
            } finally {
                conn?.disconnect()
            }
        }
        return ""
    }

    private fun isLocalHomeReferer(referer: String): Boolean {
        if (referer.isEmpty()) return false
        val home = com.phlox.tvwebbrowser.Config.HOME_PAGE_URL.lowercase()
        return referer.startsWith(home) || referer == home.removeSuffix("/")
    }

    private fun isAllowedHost(host: String): Boolean {
        if (host.isEmpty()) return false
        return ALLOWED_HOSTS.any { allowed -> host == allowed || host.endsWith(".$allowed") }
    }

    private fun defaultReferer(host: String): String = when {
        host.endsWith("bilibili.com") -> "https://www.bilibili.com/"
        host.endsWith("qq.com") -> "https://v.qq.com/"
        host.endsWith("douban.com") -> "https://movie.douban.com/"
        host.endsWith("mgtv.com") -> "https://www.mgtv.com/"
        host.endsWith("youku.com") -> "https://www.youku.com/"
        host.endsWith("yangshipin.cn") -> "https://www.yangshipin.cn/"
        host.endsWith("ixigua.com") -> "https://www.ixigua.com/"
        else -> ""
    }

    private fun charsetOf(contentType: String): Charset {
        val name = Regex("charset\\s*=\\s*([^;\\s]+)", RegexOption.IGNORE_CASE)
            .find(contentType)?.groupValues?.get(1)?.trim('"', '\'')
        return try {
            if (name.isNullOrEmpty()) Charsets.UTF_8 else Charset.forName(name)
        } catch (e: Exception) {
            Charsets.UTF_8
        }
    }

    private fun error(code: Int, message: String): WebResourceResponse {
        val body = "{\"error\":\"" + message.replace("\"", "\\\"") + "\"}"
        val headers = HashMap<String, String>()
        headers["Content-Type"] = "application/json; charset=utf-8"
        headers["Access-Control-Allow-Origin"] = "*"
        return WebResourceResponse(
            "application/json",
            "utf-8",
            code,
            if (code == 404) "Not Found" else "Error",
            headers,
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )
    }
}
