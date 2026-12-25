package com.phlox.tvwebbrowser.webengine.webview

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.appcompat.app.AlertDialog
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.phlox.tvwebbrowser.AppContext
import com.phlox.tvwebbrowser.Config
import com.phlox.tvwebbrowser.R
import com.phlox.tvwebbrowser.model.BrowserTab
import com.phlox.tvwebbrowser.net.AppProxy
import com.phlox.tvwebbrowser.net.ProxySettings
import com.phlox.tvwebbrowser.utils.Utils
import com.phlox.tvwebbrowser.webengine.DownloadRequest
import com.phlox.tvwebbrowser.webengine.EngineSpecificSetting
import com.phlox.tvwebbrowser.webengine.LoadErrorKind
import com.phlox.tvwebbrowser.webengine.WebEngine
import com.phlox.tvwebbrowser.webengine.WebEngineFactory
import com.phlox.tvwebbrowser.webengine.WebEngineProvider
import com.phlox.tvwebbrowser.webengine.WebEngineProviderCallback
import com.phlox.tvwebbrowser.webengine.WebEngineCallbacks
import com.phlox.tvwebbrowser.webengine.VirtualCursorSupport
import com.phlox.tvwebbrowser.webengine.SiteViewSupport
import com.phlox.tvwebbrowser.webengine.SiteDataKind
import com.phlox.tvwebbrowser.webengine.CursorModes
import com.phlox.tvwebbrowser.webengine.FindInPageSupport
import com.phlox.tvwebbrowser.webengine.FindResult
import com.phlox.tvwebbrowser.webengine.MediaPlaybackSupport
import com.phlox.tvwebbrowser.webengine.MediaCommand
import com.phlox.tvwebbrowser.webengine.MediaState
import com.phlox.tvwebbrowser.webengine.PageVideo
import com.phlox.tvwebbrowser.webengine.PageVideoMatch
import com.phlox.tvwebbrowser.webengine.PageVideosSupport
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import com.phlox.tvwebbrowser.widgets.cursor.CursorDrawerDelegate
import com.phlox.tvwebbrowser.widgets.cursor.CursorLayout
import com.phlox.tvwebbrowser.widgets.cursor.PointerMode
import org.json.JSONException
import org.json.JSONObject


class WebViewWebEngine(val tab: BrowserTab) : WebEngine, VirtualCursorSupport, SiteViewSupport,
    MediaPlaybackSupport, PageVideosSupport, FindInPageSupport, CursorDrawerDelegate.Callback {
    private var webView: WebViewEx? = null
    /** The cursor mode the engine shows, kept when its view is created again (a new view starts in it) */
    private var virtualCursorMode = true
    internal var callback: WebEngineCallbacks? = null
    /** The cursor surface around [webView] and the fullscreen view, created and dropped together with [webView] */
    private var cursorLayout: CursorLayout? = null
    private val _cursorModes = MutableStateFlow(CursorModes())
    override val cursorModes: StateFlow<CursorModes> = _cursorModes.asStateFlow()
    private var fullScreenView: View? = null
    private val _mediaState = MutableStateFlow<MediaState?>(null)
    override val mediaState: StateFlow<MediaState?> = _mediaState.asStateFlow()
    private val _pageVideos = MutableStateFlow<List<PageVideo>>(emptyList())
    override val pageVideos: StateFlow<List<PageVideo>> = _pageVideos.asStateFlow()
    private val _mediaVideo = MutableStateFlow(PageVideoMatch.NONE)
    override val mediaVideo: StateFlow<PageVideoMatch> = _mediaVideo.asStateFlow()
    private val _findResult = MutableStateFlow<FindResult?>(null)
    override val findResult: StateFlow<FindResult?> = _findResult.asStateFlow()
    /** The text of the search in the view, null while there is none */
    private var findQuery: String? = null
    private val jsInterface = AndroidJSInterface(this)
    /** The page whose renderer died while the tab was shown: the next view shows the page of the crash for it */
    private var lostPage: LostPage? = null

    private class LostPage(val url: String, val crashed: Boolean)

    override fun getWebEngineName(): String = "WebView"

    override fun getCookies(url: String): String? = CookieManager.getInstance().getCookie(url)

    override fun isSameSession(internalRepresentation: Any): Boolean {
        return internalRepresentation == webView
    }

    override val url: String?
        get() = webView?.url

    override val userAgentString: String?
        get() = webView?.settings?.userAgentString

    /** The view of the host, as the core sets it */
    private var hostDesktopView = false
    /** The view the WebView has: the one of the host, except on pages that need the mobile view */
    private var appliedDesktopView = false
    /** The User-Agent of the user the WebView has: none on pages that need the mobile view */
    private var appliedUserAgent: String? = null
    /** The page got the legacy-compatible desktop User-Agent (爱奇艺旧内核) */
    private var appliedIqiyiLegacy = false
    /** The view was corrected when a page started, so the page loaded again */
    private var siteViewCorrected = false

    override var desktopView: Boolean
        get() = hostDesktopView
        set(value) {
            hostDesktopView = value
            applySiteView(webView?.url)
        }

    override var userAgentOverride: String? = null
        set(value) {
            field = value
            applySiteView(webView?.url)
        }

    /**
     * Gives the WebView the view for [url]. Pages that need the mobile view get the system User-Agent, also
     * when the user chose another one.
     * @return true if the view changed
     */
    private fun applySiteView(url: String?): Boolean {
        val mobilePage = MobileViewPages.matches(url)
        val desktop = hostDesktopView && !mobilePage
        val userAgent = if (mobilePage) null else userAgentOverride
        val iqiyiLegacy = desktop && DesktopUserAgent.legacyForIqiyi(url)
        if (desktop == appliedDesktopView && userAgent == appliedUserAgent && iqiyiLegacy == appliedIqiyiLegacy) return false
        appliedDesktopView = desktop
        appliedUserAgent = userAgent
        appliedIqiyiLegacy = iqiyiLegacy
        webView?.setSiteView(desktop, userAgent, iqiyiLegacy)
        applyPointerMode()
        return true
    }

    /** The cursor is a mouse for pages in the desktop view, a finger for the others */
    private fun applyPointerMode() {
        cursorLayout?.cursorDrawerDelegate?.pointerMode = if (appliedDesktopView) PointerMode.MOUSE else PointerMode.TOUCH
    }

    override fun saveState(): Any {
        val bundle = Bundle()
        webView?.saveState(bundle)
        return bundle
    }

    override fun restoreState(savedInstanceState: Any) {
        if (savedInstanceState is Bundle) {
            webView?.restoreState(savedInstanceState)
        } else {
            throw IllegalArgumentException("savedInstanceState must be Bundle")
        }
    }

    override fun stateFromBytes(bytes: ByteArray): Any? =
        Utils.bytesToBundle(bytes)

    override fun loadUrl(url: String) {
        if (callback?.shouldOverrideUrlLoading(url) == true) {
            return
        }
        applySiteView(url)
        webView?.loadUrl(url)
    }

    override fun canGoForward(): Boolean {
        return webView?.canGoForward() ?: false
    }

    override fun goForward() {
        webView?.goForward()
    }

    override fun canZoomIn(): Boolean {
        return webView?.canZoomIn() ?: false
    }

    override fun zoomIn() {
        webView?.zoomIn()
    }

    override fun canZoomOut(): Boolean {
        return webView?.canZoomOut() ?: false
    }

    override fun zoomOut() {
        webView?.zoomOut()
    }

    override fun zoomBy(zoomBy: Float) {
        webView?.zoomBy(zoomBy)
    }

    override fun evaluateJavascript(script: String) {
        webView?.evaluateJavascript(script, null)
    }

    override fun setNetworkAvailable(connected: Boolean) {
        webView?.setNetworkAvailable(connected)
    }

    override fun getView(): View? {
        return webView
    }

    @Throws(Exception::class)
    override fun getOrCreateView(activityContext: Context): View {
        if (webView == null) {
            val webView = WebViewEx(activityContext, webViewCallback, jsInterface)
            webView.setVirtualCursorMode(virtualCursorMode)
            if (appliedDesktopView || appliedUserAgent != null) webView.setSiteView(appliedDesktopView, appliedUserAgent, appliedIqiyiLegacy)
            cursorLayout = CursorLayout(activityContext).apply {
                addView(webView)
                cursorEnabled = virtualCursorMode
                cursorDrawerDelegate.callback = this@WebViewWebEngine
                cursorDrawerDelegate.snapProvider = object : CursorDrawerDelegate.SnapProvider {
                    override fun findTarget(directionX: Float, directionY: Float, fromX: Float, fromY: Float,
                                            maxJumpPx: Float,
                                            onResult: (android.graphics.PointF?) -> Unit) {
                        val layout = cursorLayout
                        //fullscreen views and players keep their own D-pad handling: no snapping over them
                        if (layout == null || fullScreenView != null ||
                            layout.width <= 0 || layout.height <= 0) {
                            onResult(null)
                            return
                        }
                        webView.findSnapTarget(directionX, directionY, fromX, fromY,
                            layout.width, layout.height, maxJumpPx) {
                            onResult(it)
                        }
                    }

                    override fun clearHighlight() {
                        webView.clearSnapHighlight()
                    }
                }
                mouseClicks = WebViewMouseClicks.get(activityContext)
            }
            applyPointerMode()
            _cursorModes.value = CursorModes(directNavigation = !virtualCursorMode)
            //the matches of findAllAsync, counted on: their number grows until it is done
            webView.setFindListener { activeMatchOrdinal, numberOfMatches, _ ->
                val query = findQuery ?: return@setFindListener
                _findResult.value = FindResult(query, if (numberOfMatches > 0) activeMatchOrdinal + 1 else 0,
                    numberOfMatches)
            }
            this.webView = webView
            lostPage?.let {
                lostPage = null
                webView.showLoadErrorPage(LoadErrorKind.CRASHED, it.url,
                    if (it.crashed) "RENDER_PROCESS_CRASHED" else "RENDER_PROCESS_KILLED")
            }
        }
        return webView!!
    }

    override fun canGoBack(): Boolean {
        return webView?.canGoBack() ?: false
    }

    override fun goBack() {
        webView?.goBack()
    }

    override fun reload() {
        webView?.reload()
    }

    override fun stopLoading() {
        webView?.stopLoading()
    }

    override fun onResume() {
        webView?.onResume()
    }

    override fun onPause() {
        webView?.onPause()
    }

    override fun hideFullscreenView() {
        webView?.hideCustomView()
    }

    override fun togglePlayback() {
        webView?.mediaCommand(MediaCommand.TOGGLE)
    }

    override fun stopPlayback() {
        webView?.mediaCommand(MediaCommand.STOP)
    }

    override fun rewind() {
        webView?.mediaCommand(MediaCommand.REWIND)
    }

    override fun fastForward() {
        webView?.mediaCommand(MediaCommand.FAST_FORWARD)
    }

    override fun seekTo(position: Double) {
        webView?.seekMediaTo(position)
    }

    override fun seekBy(delta: Double) {
        webView?.seekMediaBy(delta)
    }

    override fun pausePlayback() {
        webView?.mediaCommand(MediaCommand.PAUSE)
    }

    override fun resumePlayback() {
        webView?.mediaCommand(MediaCommand.PLAY)
    }

    override fun toggleFullscreen() {
        val wv = webView ?: return
        // requestFullscreen() from evaluateJavascript has no user activation, so the Fullscreen API
        // (and sites like iQiyi) silently reject it. A real double tap carries user activation and
        // triggers the site's own double-click-to-fullscreen. Tap at the center of the video, or of
        // the WebView when the script reports no rect.
        wv.evaluateJavascript("(typeof tvBroGetVideoRect === 'function') ? tvBroGetVideoRect() : null") { result ->
            var center: Pair<Float, Float>? = null
            if (result != null && result != "null") {
                try {
                    val obj = JSONObject(result)
                    val fx = obj.optDouble("fx", Double.NaN)
                    val fy = obj.optDouble("fy", Double.NaN)
                    if (!fx.isNaN() && !fy.isNaN() && fx in 0.0..1.0 && fy in 0.0..1.0) {
                        center = (fx * wv.width).toFloat() to (fy * wv.height).toFloat()
                    }
                } catch (e: JSONException) {
                    // fall through to the center of the WebView
                }
            }
            val (cx, cy) = center ?: (wv.width / 2f to wv.height / 2f)
            dispatchDoubleTap(wv, cx, cy)
        }
    }

    /**
     * Taps the page's fullscreen or exit-fullscreen button when it has one, with a real touch so the page
     * gets user activation for requestFullscreen(); [onUnhandled] runs when there is no such button.
     * Returns true when the lookup was started.
     */
    fun tapPageFullscreenButton(onUnhandled: () -> Unit): Boolean {
        val wv = webView ?: return false
        wv.evaluateJavascript("(typeof tvBroFindFullscreenButton==='function') ? tvBroFindFullscreenButton() : null") { result ->
            if (result != null && result != "null") {
                try {
                    val obj = JSONObject(result)
                    if (obj.optBoolean("exited", false)) return@evaluateJavascript
                    if (obj.optBoolean("found", false)) {
                        val fx = obj.optDouble("fx", Double.NaN)
                        val fy = obj.optDouble("fy", Double.NaN)
                        if (!fx.isNaN() && !fy.isNaN() && fx in 0.0..1.0 && fy in 0.0..1.0) {
                            dispatchTap(wv, (fx * wv.width).toFloat(), (fy * wv.height).toFloat())
                            return@evaluateJavascript
                        }
                    }
                } catch (e: JSONException) {
                    // fall through to the unhandled path
                }
            }
            onUnhandled()
        }
        return true
    }

    /** Dispatches a real tap at ([x], [y]) so the page handles it with user activation */
    private fun dispatchTap(view: WebView, x: Float, y: Float) {
        val t = SystemClock.uptimeMillis()
        dispatchTouch(view, t, t, MotionEvent.ACTION_DOWN, x, y)
        dispatchTouch(view, t, t + 40, MotionEvent.ACTION_UP, x, y)
    }

    private fun dispatchTouch(view: WebView, downTime: Long, eventTime: Long, action: Int, x: Float, y: Float) {
        val event = MotionEvent.obtain(downTime, eventTime, action, x, y, 0)
        try {
            view.dispatchTouchEvent(event)
        } finally {
            event.recycle()
        }
    }

    /** Dispatches a real double tap (two quick taps) at ([x], [y]) so the page handles it with user activation */
    private fun dispatchDoubleTap(view: WebView, x: Float, y: Float) {
        val t0 = SystemClock.uptimeMillis()
        dispatchTouch(view, t0, t0, MotionEvent.ACTION_DOWN, x, y)
        dispatchTouch(view, t0, t0 + 40, MotionEvent.ACTION_UP, x, y)
        val t1 = t0 + 120
        dispatchTouch(view, t1, t1, MotionEvent.ACTION_DOWN, x, y)
        dispatchTouch(view, t1, t1 + 40, MotionEvent.ACTION_UP, x, y)
    }

    override fun find(text: String) {
        if (text.isEmpty()) {
            clearFind()
            return
        }
        findQuery = text
        webView?.findAllAsync(text)
    }

    override fun findNext(forward: Boolean) {
        if (findQuery == null) return
        webView?.findNext(forward)
    }

    override fun clearFind() {
        findQuery = null
        webView?.clearMatches()
        _findResult.value = null
    }

    override suspend fun renderThumbnail(bitmap: Bitmap?): Bitmap? {
        return webView?.renderThumbnail(bitmap)
    }

    override fun onAttachToWindow(callback: WebEngineCallbacks, parent: ViewGroup) {
        this.callback = callback
        val cursorLayout = cursorLayout ?: throw IllegalStateException("WebView is null")
        (cursorLayout.parent as? ViewGroup)?.removeView(cursorLayout)
        parent.removeAllViews()
        parent.addView(cursorLayout)
        onResume()
    }

    override fun onDetachFromWindow(completely: Boolean, destroyTab: Boolean) {
        onPause()
        cursorLayout?.let { (it.parent as? ViewGroup)?.removeView(it) }
        callback = null
        if (completely) {
            // The tab is gone (closed, or the activity is being destroyed): the view is forgotten
            // and its native memory (decoders, GPU surfaces, the renderer) is released for good.
            dropView(destroy = true)
        }
    }

    override fun trimMemory() {
        val webView = webView
        if (webView != null && !webView.isAttachedToWindow) {
            // A background tab under memory pressure: releasing the native memory is the point of
            // the trim, not just forgetting the view (which would leave it to the garbage collector).
            dropView(destroy = true)
        }
    }

    /** Forgets the view and its cursor surface (taking them out of the window); a new one is created when needed */
    private fun dropView(destroy: Boolean) {
        cursorLayout?.let { (it.parent as? ViewGroup)?.removeView(it) }
        webView?.releaseMediaControls()
        if (destroy) {
            webView?.destroy()
        }
        webView = null
        cursorLayout = null
        _mediaState.value = null
        _pageVideos.value = emptyList()
        _mediaVideo.value = PageVideoMatch.NONE
        findQuery = null
        _findResult.value = null
    }

    override fun onLongPress(x: Int, y: Int) {
        webView?.let {
            it.evaluateJavascript(Scripts.LONG_PRESS_SCRIPT) { href ->
                val linkUrl = if (href == "null") null else href
                webViewCallback.onContextMenu(
                    it.currentOriginalUrl.toString(),
                    linkUrl, x, y
                )
            }
        }
    }

    override fun isVirtualCursorMode(): Boolean {
        return cursorLayout?.cursorEnabled ?: virtualCursorMode
    }

    override fun setVirtualCursorMode(enabled: Boolean) {
        virtualCursorMode = enabled
        cursorLayout?.let {
            it.cursorEnabled = enabled
            if (enabled) {
                it.cursorDrawerDelegate.animateAppearing()
            }
        }
        webView?.setVirtualCursorMode(enabled)
        _cursorModes.update { it.copy(directNavigation = !enabled) }
    }

    override fun onGrabModeChanged(grabMode: Boolean) {
        _cursorModes.update { it.copy(grab = grabMode) }
    }

    override fun getCursorDrawerDelegate(): CursorDrawerDelegate? {
        return cursorLayout?.cursorDrawerDelegate
    }

    /**
     * Hands a D-pad key straight to the [CursorLayout] (bypassing the view tree), called by the
     * activity in the cursor mode so the D-pad moves the cursor without also scrolling the page.
     */
    fun handleDpadKey(event: android.view.KeyEvent): Boolean {
        val cl = cursorLayout ?: return false
        return cl.dispatchKeyEvent(event)
    }

    /**
     * Hands a press of OK straight to the [CursorLayout], called by the activity in the cursor mode:
     * a page whose view took the focus away (a fullscreen view, a lost focus) or whose player takes
     * Enter would otherwise never let the press reach the cursor, and the key would look dead.
     */
    fun handleOkKey(event: android.view.KeyEvent): Boolean {
        val cl = cursorLayout ?: return false
        return cl.dispatchKeyEvent(event)
    }

    private val webViewCallback = object : WebViewEx.Callback {
        override fun getActivity(): Activity? {
            return callback?.getActivity()
        }

        override fun onOpenInNewTabRequested(url: String) {
            callback?.onOpenInNewTabRequested(url, true)
        }

        override fun onDownloadRequested(url: String) {
            callback?.onDownloadRequested(DownloadRequest.forLink(url, tab.url, userAgentString, getCookies(url)))
        }

        override fun onThumbnailError() {
            //nop for now
        }

        override fun onShowCustomView(view: View) {
            callback?.onPrepareForFullscreen()
            webView?.visibility = View.GONE
            cursorLayout?.apply {
                addView(view)
            }
            fullScreenView = view
        }

        override fun onHideCustomView() {
            if (fullScreenView != null) {
                cursorLayout?.removeView(fullScreenView)
                fullScreenView = null
            }
            webView?.visibility = View.VISIBLE
            callback?.onExitFullscreen()
        }

        override fun onRenderProcessGone(didCrash: Boolean) {
            val webView = webView ?: return
            val url = webView.url ?: tab.url
            if (fullScreenView != null) {
                fullScreenView = null
                callback?.onExitFullscreen()
            }
            dropView(destroy = false)
            webView.destroy()
            //a background tab gets a new view, restored from its saved state, when it is shown;
            //the current one shows the page of the crash in a new view now
            val callback = callback ?: return
            this@WebViewWebEngine.callback = null
            lostPage = LostPage(url, didCrash)
            callback.onEngineViewLost()
        }

        override fun onProgressChanged(newProgress: Int) {
            callback?.onProgressChanged(newProgress)
        }

        override fun onReceivedTitle(title: String) {
            callback?.onReceivedTitle(title)
        }

        override fun requestPermissions(array: Array<String>, geo: Boolean) {
            callback?.requestPermissions(array) { results ->
                // no results (the request was cancelled) deny: the page waits for an answer
                val grantResults = IntArray(array.size) {
                    if (results[array[it]] == true) PackageManager.PERMISSION_GRANTED else PackageManager.PERMISSION_DENIED
                }
                webView?.onPermissionsResult(array, grantResults, geo)
            }
        }

        override fun onShowFileChooser(intent: Intent): Boolean {
            return callback?.pickFile(intent) { resultCode, data ->
                webView?.onFilePicked(resultCode, data)
            } ?: false
        }

        override fun onReceivedIcon(icon: Bitmap) {
            callback?.onReceivedIcon(icon)
        }

        override fun shouldOverrideUrlLoading(url: String): Boolean {
            return callback?.shouldOverrideUrlLoading(url) ?: false
        }

        override fun switchSiteView(url: String): Boolean {
            hostDesktopView = callback?.isDesktopView(url) ?: return false
            return applySiteView(url)
        }

        override fun onPageStarted(url: String?) {
            //a snap lookup or highlight of the old page must not reach the new one
            cursorLayout?.cursorDrawerDelegate?.onPageChanged()
            //a page that came in the wrong view (a redirect to or from a page that needs the mobile view, going
            //back) loads again in its own, once
            if (!siteViewCorrected && applySiteView(url)) {
                siteViewCorrected = true
                webView?.reload()
            } else {
                siteViewCorrected = false
            }
            callback?.onPageStarted(url)
        }

        override fun onScrolled(scrollY: Int, dy: Int) {
            callback?.onPageScrolled(scrollY, dy)
        }

        override fun onPageFinished(url: String?) {
            callback?.onPageFinished(url)
        }

        override fun onPageCertificateError(url: String?) {
            callback?.onPageCertificateError(url)
        }

        override fun isDialogsBlockingEnabled(): Boolean {
            return callback?.isDialogsBlockingEnabled() ?: false
        }

        override fun onBlockedAd(url: Uri) {
            callback?.onBlockedAd(url.toString())
        }

        override fun onBlockedDialog(newTab: Boolean) {
            callback?.onBlockedDialog(newTab)
        }

        override fun onCreateWindow(dialog: Boolean, userGesture: Boolean): WebViewEx? {
            return callback?.onCreateWindow(dialog, userGesture) as? WebViewEx
        }

        override fun closeWindow(window: WebView) {
            callback?.closeWindow(window)
        }

        override fun onDownloadStart(url: String, userAgent: String, contentDisposition: String, mimetype: String?, contentLength: Long) {
            callback?.onDownloadRequested(DownloadRequest(url = url, referer = tab.url, userAgent = userAgent, cookies = getCookies(url),
                mimeType = mimetype, contentDisposition = contentDisposition, size = contentLength))
        }

        override fun onCopyTextToClipboardRequested(url: String) {
            callback?.onCopyTextToClipboardRequested(url)
        }

        override fun onShareUrlRequested(url: String) {
            callback?.onShareUrlRequested(url)
        }

        override fun onOpenInExternalAppRequested(url: String) {
            callback?.onOpenInExternalAppRequested(url)
        }

        override fun onVisited(url: String) {
            callback?.onVisited(url)
        }

        override fun onMediaStateChanged(state: MediaState?) {
            _mediaState.value = state
        }

        override fun onPageVideosChanged(videos: List<PageVideo>) {
            _pageVideos.value = videos
        }

        override fun onMediaVideoChanged(video: PageVideoMatch) {
            _mediaVideo.value = video
        }

        override fun onContextMenu(baseUrl:String?, href: String?, x: Int, y: Int) {
            callback?.onContextMenu(
                cursorLayout!!.cursorDrawerDelegate,
                baseUri = baseUrl,
                linkUri = href,
                srcUri = null,
                title = null,
                altText = null,
                textContent = null,
                x = x,
                y = y
            )
        }
    }

    companion object {
        init {
            WebEngineFactory.registerProvider(WebEngineProvider("WebView", object : WebEngineProviderCallback {
                override suspend fun initialize(context: Context, webViewContainer: ViewGroup) {
                    //before any WebView of the tabs loads a page
                    AppProxy.settings?.let { WebViewProxy.apply(it) }
                }

                override suspend fun applyProxy(proxy: ProxySettings?) {
                    WebViewProxy.apply(proxy)
                }

                override fun createWebEngine(tab: BrowserTab): WebEngine {
                    return WebViewWebEngine(tab)
                }

                override suspend fun clearCache(ctx: Context) {
                    WebView(ctx).clearCache(true)
                }

                override fun onThemeSettingUpdated(value: Config.Theme) {
                    //nop
                }

                override fun getWebEngineVersionString(): String {
                    val webViewPackage = WebViewCompat.getCurrentWebViewPackage(AppContext.get())
                    return (webViewPackage?.packageName ?: "unknown") + ":" + (webViewPackage?.versionName ?: "unknown")
                }

                override fun prepareIncognitoProcess() {
                    WebViewIncognitoData.prepareIncognitoProcess()
                }

                override suspend fun clearIncognitoBrowsingData(context: Context) {
                    WebViewIncognitoData.clearBrowsingData(context)
                }

                override suspend fun deleteIncognitoData() {
                    WebViewIncognitoData.deleteData()
                }

                override fun supportsSiteDataClearing(): Boolean = true

                override suspend fun clearSiteData(context: Context, host: String, kinds: Set<SiteDataKind>) {
                    WebViewSiteData.clear(context, host, kinds)
                }

                override fun onViewCreationFailed(activity: Activity, error: Throwable) {
                    showWebViewNotAvailableDialog(activity)
                }

                override fun supportsSetting(setting: EngineSpecificSetting): Boolean = when (setting) {
                    //the same features WebViewEx uses for it
                    EngineSpecificSetting.ALGORITHMIC_DARKENING -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)
                    } else {
                        WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)
                    }
                    //WebView has no blocking of trackers of its own
                    EngineSpecificSetting.TRACKING_PROTECTION -> false
                    EngineSpecificSetting.PROXY -> WebViewProxy.isSupported()
                }
            }))
        }

        private fun showWebViewNotAvailableDialog(activity: Activity) {
            val dialogBuilder = AlertDialog.Builder(activity)
                .setTitle(R.string.error)
                .setCancelable(false)
                .setMessage(R.string.err_webview_can_not_link)
                .setNegativeButton(R.string.exit) { _, _ -> activity.finish() }

            val appPackageName = "com.google.android.webview"
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$appPackageName"))
            val activities = activity.packageManager.queryIntentActivities(intent, 0)
            if (activities.size > 0) {
                dialogBuilder.setPositiveButton(R.string.find_in_apps_store) { _, _ ->
                    try {
                        activity.startActivity(intent)
                    } catch (e: Exception) {
                        e.printStackTrace()
                    }
                    activity.finish()
                }
            }
            dialogBuilder.show()
        }
    }
}