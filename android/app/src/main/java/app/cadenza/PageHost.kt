package app.cadenza

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File

/**
 * The page (the interface, dist-app, in a WebView on the app's own https origin), held by the process, not by the
 * screen: the page keeps the queue and answers the system's media controls, so it lives on while a song plays with no
 * screen at all — the app swiped away from the recent apps, the activity ended by the system — and the next screen
 * shows the same page again, as it was. Its context is the screen it is on while there is one (the WebView's pickers
 * and menus need one), the application's while there is none.
 *
 * Before the page runs: the host's transport and the contract's bridge (assets/host); the library's files proxied from
 * the host (MediaProxy); the standard output's own line to the player (NativePlayer).
 */
object PageHost {
    private const val TAG = "CadenzaHost"
    const val ORIGIN = "https://appassets.androidplatform.net"
    const val PAGE = "$ORIGIN/assets/app/index.html"
    /** how long a page shown again has to answer before it is taken as hung (ms) */
    private const val ANSWER_MS = 4000L

    private lateinit var app: Context
    private var web: WebView? = null
    private var wrapper: MutableContextWrapper? = null
    /** where the page is shown now (null: on no screen) */
    private var shownIn: ViewGroup? = null
    private val main = Handler(Looper.getMainLooper())

    private val loader by lazy {
        val builder = WebViewAssetLoader.Builder()
        // A debug build serves the interface from files/dev-app when one has been pushed there, so a change to the
        // page reaches the phone without reinstalling the app (android/README.md, the page alone).
        val dev = File(app.filesDir, "dev-app")
        if (BuildConfigFlags.debuggable(app) && File(dev, "index.html").isFile)
            builder.addPathHandler("/assets/app/", WebViewAssetLoader.InternalStoragePathHandler(app, dev))
        builder.addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(app)).build()
    }
    private val media by lazy { MediaProxy(app) }

    /** Show the page in `parent` (made and loaded the first time, else the one there is, moved from where it was). */
    fun attach(screen: Context, parent: ViewGroup) {
        app = screen.applicationContext
        val view = web ?: make().also { web = it }
        wrapper?.baseContext = screen
        (view.parent as? ViewGroup)?.removeView(view)
        parent.addView(view)
        shownIn = parent
    }

    /** The screen is back from the background: the page is drawn again, whole (window.cadenzaShown). On some phones
     *  it came back black until a touch: its last picture gone with the background and nothing on the page changing to
     *  draw another (4.1.0, a listener's phone). */
    fun shown() {
        val view = web ?: return
        view.invalidate()
        // (and a page that does not answer at all — its renderer frozen or hung while the app was away, the screen
        // black and nothing taking a touch: 5.0.3, audit D11 — is made again, as a crashed one is: it starts as on a
        // launch, with the queue it kept, paused where it last stood — better than a screen that never answers)
        var answered = false
        view.evaluateJavascript("window.cadenzaShown && window.cadenzaShown(), 1") { answered = true }
        main.postDelayed({
            if (answered || web !== view) return@postDelayed
            Log.e(TAG, "the page did not answer on coming back; loading it again")
            renew(view)
        }, ANSWER_MS)
    }

    /** The page made again in a new WebView where the old one was shown (a dead or hung renderer). */
    private fun renew(view: WebView) {
        val parent = shownIn
        parent?.removeView(view)
        view.destroy()
        web = null
        NodeHost.page = null
        if (parent != null) attach(parent.context, parent)
    }

    /** The system's back, asked of the page first (window.cadenzaBack: an open menu, a dialog, the playing page, a page
     *  below another); `leave` when it had nowhere to go back to, or no page answers. */
    fun back(leave: () -> Unit) {
        val view = web ?: return leave()
        view.evaluateJavascript("window.cadenzaBack ? window.cadenzaBack() : false") { taken ->
            if (taken != "true") leave()
        }
    }

    /** The screen goes: the page stays, on no screen, until the next one. */
    fun detach(parent: ViewGroup) {
        val view = web ?: return
        if (shownIn !== parent) return
        parent.removeView(view)
        shownIn = null
        wrapper?.baseContext = app
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun make(): WebView {
        val context = MutableContextWrapper(app).also { wrapper = it }
        val view = WebView(context)
        // (its ground before the page's first frame: the page's own, not the browser's white or a black screen)
        view.setBackgroundColor(SystemBars.groundOf(app))
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.mediaPlaybackRequiresUserGesture = false
        // The page lays itself out in CSS px for the screen's width: the system's font size scaling only its text
        // (the WebView's default) made lines and titles wider than the boxes laid out for them, and pages could be
        // pushed sideways
        view.settings.textZoom = 100
        // (the page runs the queue and answers the media controls with no screen: its renderer keeps the app's own
        // standing — a playing app's foreground service — out of sight too. By default it drops to a cached process as
        // soon as the page is not shown, and the system froze it, or took its memory and the page started again blank:
        // the controls did nothing and the app came back black, 2026-12-11)
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        view.webViewClient = client
        connect(view)
        view.loadUrl(PAGE)
        return view
    }

    /** The transport (assets/host/transport.js) and the bridge (bridge.js, from the contract) before the page's own
     *  scripts, the page's frames passed to the host, and the player's line. */
    private fun connect(view: WebView) {
        check(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) { "WebView too old" }
        check(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) { "WebView too old" }
        val origins = setOf(ORIGIN)
        WebViewCompat.addWebMessageListener(view, "cadenzaHost", origins) { _, message, _, isMainFrame, reply ->
            if (!isMainFrame) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            // (the latest page's reply channel: a reload brings a new one)
            if (data == "{\"t\":\"h\"}") NodeHost.page = { frame -> main.post { reply.postMessage(frame) } }
            NodeHost.toNode(data)
        }
        val scripts = listOf("host/transport.js", "host/bridge.js").joinToString("\n") { name ->
            app.assets.open(name).bufferedReader().use { it.readText() }
        }
        WebViewCompat.addDocumentStartJavaScript(view, scripts, origins)
        // (the standard output's own line, straight to the player: its clock should not wait on Node)
        WebViewCompat.addWebMessageListener(view, "cadenzaPlayer", origins) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) message.data?.let { NativePlayer.fromPage(it, reply) }
        }
        // (the system's bars: their room for the page, hidden or shown as it asks — SystemBars)
        WebViewCompat.addWebMessageListener(view, "cadenzaScreen", origins) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) message.data?.let { SystemBars.fromPage(it, reply) }
        }
    }

    /** The interface's files and the library's, for a page of the app's (this one, and the overlay lyrics'). */
    fun serve(request: WebResourceRequest): WebResourceResponse? =
        try {
            media.intercept(request) ?: loader.shouldInterceptRequest(request.url)
        } catch (e: Exception) {
            Log.w(TAG, "request failed: ${request.url.path}", e)
            null
        }

    private val client = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            serve(request)

        // (the page never navigates away: links open in the browser)
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (url.scheme == "https" && url.host != Uri.parse(ORIGIN).host)
                app.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return url.toString() != PAGE
        }

        // The page's renderer died (crashed, or the system took its memory): unhandled, Android ends the whole app
        // with it. The dead WebView goes and a new one loads the page again where the old one was shown (on the next
        // screen, if there is none now); the host's Node, the library and the settings are untouched, and the page
        // starts as it does on a launch (2026-12-07: Chrome 124's renderer crashed in the emulator as the screen turned).
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.e(TAG, "the page's renderer is gone (crashed: ${detail.didCrash()}); loading it again")
            if (view !== web) return true
            renew(view)
            return true
        }
    }
}
