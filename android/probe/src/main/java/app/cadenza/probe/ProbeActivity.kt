package app.cadenza.probe

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject

/**
 * The probe's one screen: a WebView showing assets/probe/index.html from the app's own https origin (as the real host
 * will serve the interface), with a small bridge for the page to report through and to ask for the native checks.
 */
class ProbeActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var report: Report
    private val loader by lazy {
        WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
    }

    // the background audio check: the page's ticks (one a second while its tone plays) against when the app was away
    private val ticks = mutableListOf<Pair<Long, Double>>()
    private var awayAt = 0L

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        report = Report(this)
        WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)
        }
        web.addJavascriptInterface(Bridge(), "Probe")
        setContentView(web)
        report.put("device", DeviceFacts.device(this))
        web.loadUrl("https://appassets.androidplatform.net/assets/probe/index.html")
    }

    override fun onPause() {
        super.onPause()
        awayAt = SystemClock.elapsedRealtime()
    }

    override fun onResume() {
        super.onResume()
        if (awayAt == 0L) return
        val back = SystemClock.elapsedRealtime()
        val during = synchronized(ticks) { ticks.filter { it.first in awayAt..back } }
        if (synchronized(ticks) { ticks.isNotEmpty() }) {
            // (the tone's clock while away: did the page's audio go on, and did its script keep running?)
            val audioAdvance = if (during.size >= 2) during.last().second - during.first().second else 0.0
            val gaps = during.zipWithNext { a, b -> b.first - a.first }
            report.put(
                "backgroundAudio",
                JSONObject()
                    .put("awaySeconds", (back - awayAt) / 1000.0)
                    .put("ticksWhileAway", during.size)
                    .put("audioClockAdvanceSeconds", audioAdvance)
                    .put("longestTickGapMs", gaps.maxOrNull() ?: JSONObject.NULL),
            )
        }
        awayAt = 0L
    }

    private fun hasAudioPermission(): Boolean {
        val p = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE
        if (checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) return true
        requestPermissions(arrayOf(p), 1)
        return false
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) scanMusic()
        else report.put("musicScan", JSONObject().put("error", "permission refused"))
        refreshPage()
    }

    private fun scanMusic() {
        val roots = listOf(Environment.DIRECTORY_MUSIC, Environment.DIRECTORY_DOWNLOADS)
            .map { Environment.getExternalStoragePublicDirectory(it).absolutePath }
        report.put("musicScan", JSONObject().put("state", "running").put("roots", JSONArray(roots)))
        refreshPage()
        NodeRunner.scan(this, roots) { result ->
            report.put("musicScan", result)
            // (then the same from Java and from the media index, one after the other: never two walks at once)
            report.put("musicScanJava", FileTiming.measure(this, roots))
            refreshPage()
        }
    }

    private fun refreshPage() = runOnUiThread { web.evaluateJavascript("window.showReport && showReport()", null) }

    /** What the page may call (window.Probe). */
    inner class Bridge {
        @JavascriptInterface
        fun put(section: String, json: String) = report.put(section, JSONObject(json))

        @JavascriptInterface
        fun report(): String = report.json()

        @JavascriptInterface
        fun reportPath(): String = report.path

        @JavascriptInterface
        fun usbAudio() = report.put("usbAudio", DeviceFacts.usbAudio(this@ProbeActivity))

        @JavascriptInterface
        fun scanMusic() = runOnUiThread { if (hasAudioPermission()) this@ProbeActivity.scanMusic() }

        /** The rhythm networks' timing (ModelTiming), on a thread of its own; the report fills in as each run ends. */
        @JavascriptInterface
        fun models() {
            report.put("models", JSONObject().put("state", "running"))
            Thread {
                val result = ModelTiming.measure(this@ProbeActivity) { partial -> report.put("models", partial); refreshPage() }
                report.put("models", result)
                refreshPage()
            }.start()
        }

        /** Landscape, as the effect lyrics are watched (the frame times are taken so), or back to portrait. */
        @JavascriptInterface
        fun landscape(on: Boolean) = runOnUiThread {
            requestedOrientation =
                if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }

        @JavascriptInterface
        fun tick(audioTime: Double) {
            synchronized(ticks) {
                ticks.add(SystemClock.elapsedRealtime() to audioTime)
                if (ticks.size > 4000) ticks.subList(0, 1000).clear()
            }
        }
    }
}
