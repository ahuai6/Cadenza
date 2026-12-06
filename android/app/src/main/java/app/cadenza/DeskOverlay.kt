package app.cadenza

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.WindowManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/**
 * The lyrics over other apps: the desktop lyrics' setting on a phone. While it is on and the app is out of sight, the
 * interface's own lyric lines (ui/DeskLyrics.tsx, the page at #desk) float in a window of the system's over whatever is
 * on the screen; back in the app they go, the app shows the lyrics itself. The main page feeds the lines through the
 * host (desk:feed); the overlay's page hears them on its own line (assets/host/desk.js). Unlocked, the lines are
 * dragged up and down and their buttons show; locked, a touch goes through them. Drawing over other apps is the
 * listener's to allow: turning the setting on without it opens the system's page for it.
 */
object DeskOverlay {
    private const val TAG = "CadenzaDesk"
    private const val PREFS = "desk"
    /** the window's height for a size of its lines (CSS px of the main line), as the desktop window's (190 for 34) */
    private const val HEIGHT_PER_SIZE = 5.6f
    private const val MIN_HEIGHT_DP = 110

    private lateinit var app: Context
    private val main = Handler(Looper.getMainLooper())
    private var on = false
    private var locked = false
    private var size = 34
    /** the latest lines, given to a page that has just come up */
    private var lastFeed: String? = null
    private var frame: FrameLayout? = null
    private var web: WebView? = null
    private var page: JavaScriptReplyProxy? = null
    private var params: WindowManager.LayoutParams? = null
    /** the setting was turned on without the permission: its page was opened once for it */
    private var asked = false

    fun init(context: Context) {
        app = context.applicationContext
    }

    /** The setting as the host has it (desk:sync). */
    fun sync(o: JSONObject) = main.post {
        val wasOn = on
        on = o.optBoolean("on")
        locked = o.optBoolean("locked")
        size = o.optInt("size", 34)
        if (on && !wasOn) asked = false
        if (on && !Settings.canDrawOverlays(app) && !asked && NativePlayer.visible) {
            asked = true
            runCatching {
                app.startActivity(
                    Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${app.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }.onFailure { Log.w(TAG, "no page for the overlay permission", it) }
        }
        tellState()
        layout()
        update()
    }

    /** The lines and the song's time from the main page (desk:feed). */
    fun feed(json: String) = main.post {
        lastFeed = json
        page?.let { runCatching { it.postMessage("{\"e\":\"feed\",\"d\":$json}") } }
    }

    /** Shown or not: on, allowed, and the app out of sight. */
    fun update() = main.post {
        val want = on && Settings.canDrawOverlays(app) && !NativePlayer.visible
        if (want && frame == null) show() else if (!want && frame != null) hide()
    }

    private fun wm() = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun show() {
        val density = app.resources.displayMetrics.density
        val view = WebView(app).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    PageHost.serve(request)

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            }
        }
        val origins = setOf(PageHost.ORIGIN)
        WebViewCompat.addDocumentStartJavaScript(
            view,
            app.assets.open("host/desk.js").bufferedReader().use { it.readText() },
            origins,
        )
        WebViewCompat.addWebMessageListener(view, "cadenzaDesk", origins) { _, message, _, isMainFrame, reply ->
            if (!isMainFrame) return@addWebMessageListener
            val op = runCatching { JSONObject(message.data ?: "").optString("op") }.getOrNull() ?: return@addWebMessageListener
            if (op == "hello") {
                page = reply
                tellState()
                lastFeed?.let { feed(it) }
            } else {
                // (its buttons change the setting in the host, as the desktop window's do, asked in the page's place;
                // the host says back with desk:sync)
                NodeHost.ask("desk:op", JSONArray().put(op))
            }
        }
        val holder = DragFrame(app).apply { addView(view) }
        val p = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            heightPx(density),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            flags(),
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            y = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getInt("y", (app.resources.displayMetrics.heightPixels * 0.62f).toInt())
        }
        runCatching { wm().addView(holder, p) }.onFailure {
            Log.w(TAG, "the overlay was refused", it)
            view.destroy()
            return
        }
        frame = holder
        web = view
        params = p
        view.loadUrl("${PageHost.PAGE}#desk")
    }

    private fun hide() {
        val f = frame ?: return
        runCatching { wm().removeView(f) }
        web?.destroy()
        frame = null
        web = null
        page = null
        params = null
    }

    private fun flags(): Int {
        var f = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        if (locked) f = f or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        return f
    }

    private fun heightPx(density: Float) =
        (maxOf(MIN_HEIGHT_DP.toFloat(), size * HEIGHT_PER_SIZE) * density).toInt()

    /** Locked or not, its size: the window's flags and height again. */
    private fun layout() {
        val f = frame ?: return
        val p = params ?: return
        p.flags = flags()
        p.height = heightPx(app.resources.displayMetrics.density)
        runCatching { wm().updateViewLayout(f, p) }
    }

    private fun tellState() {
        val state = JSONObject().put("locked", locked).put("size", size).put("hovered", !locked)
        page?.let { runCatching { it.postMessage(JSONObject().put("e", "state").put("d", state).toString()) } }
    }

    /** The overlay's frame: a finger's move up or down (past the system's slop) moves the window; a tap goes on to the
     *  lines and their buttons. */
    private class DragFrame(context: Context) : FrameLayout(context) {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var downY = 0f
        private var startY = 0
        private var dragging = false

        override fun onInterceptTouchEvent(e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downY = e.rawY
                    startY = params?.y ?: 0
                    dragging = false
                }
                MotionEvent.ACTION_MOVE -> if (abs(e.rawY - downY) > slop) dragging = true
            }
            return dragging
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(e: MotionEvent): Boolean {
            val p = params ?: return false
            when (e.actionMasked) {
                MotionEvent.ACTION_MOVE -> {
                    p.y = (startY + (e.rawY - downY)).toInt().coerceAtLeast(0)
                    runCatching { wm().updateViewLayout(this, p) }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    dragging = false
                    app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt("y", p.y).apply()
                }
            }
            return true
        }
    }
}
