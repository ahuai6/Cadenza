package app.cadenza

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Log
import android.view.WindowInsets
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File

/**
 * The app's one screen: the interface (dist-app) in a WebView on the app's own https origin, with the host's
 * transport and the contract's bridge put on the page before it runs (assets/host), and the library's files proxied
 * from the host (MediaProxy). Node is started with the first screen and outlives it (NodeHost).
 */
class MainActivity : Activity(), HostServices.Picker {
    companion object {
        private const val ORIGIN = "https://appassets.androidplatform.net"
        private const val PAGE = "$ORIGIN/assets/app/index.html"
        private const val PICK = 1
        private const val ASK_AUDIO = 2
    }

    private lateinit var web: WebView
    private val loader by lazy {
        val builder = WebViewAssetLoader.Builder()
        // A debug build serves the interface from files/dev-app when one has been pushed there, so a change to the
        // page reaches the phone without reinstalling the app (android/README.md, the page alone).
        val dev = File(filesDir, "dev-app")
        if (BuildConfigFlags.debuggable(this) && File(dev, "index.html").isFile)
            builder.addPathHandler("/assets/app/", WebViewAssetLoader.InternalStoragePathHandler(this, dev))
        builder.addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
    }
    private val media by lazy { MediaProxy(this) }

    private lateinit var root: FrameLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NodeHost.ensureStarted(this)
        NodeHost.services.picker = this
        WebView.setWebContentsDebuggingEnabled(BuildConfigFlags.debuggable(this))
        // (the system bars stay clear of the page until the phone layout draws under them itself)
        root = FrameLayout(this)
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        }
        setContentView(root)
        showPage()
    }

    /** A WebView with the page in it, in place of the one there was (if any). */
    private fun showPage() {
        web = makeWebView()
        connectPage()
        root.addView(web)
        web.loadUrl(PAGE)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun makeWebView() = WebView(this).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                try {
                    media.intercept(request) ?: loader.shouldInterceptRequest(request.url)
                } catch (e: Exception) {
                    Log.w("CadenzaHost", "request failed: ${request.url.path}", e)
                    null
                }

            // (the page never navigates away: links open in the browser)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "https" && url.host != Uri.parse(ORIGIN).host)
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                return url.toString() != PAGE
            }

            // The page's renderer died (crashed, or the system took its memory): unhandled, Android ends the whole
            // app with it. The dead WebView goes and a new one loads the page again; the host's Node, the library
            // and the settings are untouched, and the page starts as it does on a launch (2026-12-07: Chrome 124's
            // renderer crashed in the emulator as the screen turned).
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.e("CadenzaHost", "the page's renderer is gone (crashed: ${detail.didCrash()}); loading it again")
                if (view !== web) return true
                root.removeView(view)
                view.destroy()
                NodeHost.page = null
                showPage()
                return true
            }
        }
    }

    /** The transport (assets/host/transport.js) and the bridge (bridge.js, from the contract) before the page's own
     *  scripts, and the page's frames passed to the host. */
    private fun connectPage() {
        check(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) { "WebView too old" }
        check(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) { "WebView too old" }
        val origins = setOf(ORIGIN)
        WebViewCompat.addWebMessageListener(web, "cadenzaHost", origins) { _, message, _, isMainFrame, reply ->
            if (!isMainFrame) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            // (the latest page's reply channel: a reload brings a new one)
            if (data == "{\"t\":\"h\"}") NodeHost.page = { frame -> runOnUiThread { reply.postMessage(frame) } }
            NodeHost.toNode(data)
        }
        val scripts = listOf("host/transport.js", "host/bridge.js").joinToString("\n") { name ->
            assets.open(name).bufferedReader().use { it.readText() }
        }
        WebViewCompat.addDocumentStartJavaScript(web, scripts, origins)
    }

    override fun onDestroy() {
        if (NodeHost.services.picker === this) NodeHost.services.picker = null
        NodeHost.page = null
        web.destroy()
        super.onDestroy()
    }

    // (back leaves the app as it is, playing on: the page's own back steps come with the phone layout)
    @Deprecated("Activity's own back handling")
    override fun onBackPressed() {
        moveTaskToBack(true)
    }

    /* ---------- the system's pickers, for the host ---------- */

    private var picking: ((List<String>?) -> Unit)? = null
    private var pickingDirectory = false
    private var afterPermission: (() -> Unit)? = null

    override fun open(directory: Boolean, multiple: Boolean, mimeTypes: List<String>, done: (List<String>?) -> Unit) {
        runOnUiThread {
            picking?.invoke(null)
            picking = done
            pickingDirectory = directory
            val launch = {
                val intent = if (directory) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE) else
                    Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = mimeTypes.singleOrNull() ?: "*/*"
                        if (mimeTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
                    }
                startActivityForResult(intent, PICK)
            }
            // (a music folder is read as plain files by the host: that needs the audio permission first)
            if (directory && !hasAudioPermission()) {
                afterPermission = launch
                requestPermissions(arrayOf(audioPermission()), ASK_AUDIO)
            } else launch()
        }
    }

    private fun audioPermission() = Manifest.permission.READ_MEDIA_AUDIO

    private fun hasAudioPermission() = checkSelfPermission(audioPermission()) == PackageManager.PERMISSION_GRANTED

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != ASK_AUDIO) return
        val next = afterPermission
        afterPermission = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) next?.invoke()
        else finishPick(null)
    }

    @Deprecated("Activity's own result handling")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK) return
        if (resultCode != RESULT_OK || data == null) return finishPick(null)
        if (pickingDirectory) return finishPick(data.data?.let(::treePath)?.let(::listOf))
        val uris = data.clipData?.let { c -> (0 until c.itemCount).map { c.getItemAt(it).uri } } ?: listOfNotNull(data.data)
        Thread { finishPick(uris.mapNotNull(::copyPicked).ifEmpty { null }) }.start()
    }

    private fun finishPick(paths: List<String>?) {
        val done = picking
        picking = null
        done?.invoke(paths)
    }

    /** A picked folder's path in shared storage (the primary volume, or a card by its id). */
    private fun treePath(uri: Uri): String? {
        val id = DocumentsContract.getTreeDocumentId(uri)
        val volume = id.substringBefore(':')
        val rest = id.substringAfter(':', "")
        val base = if (volume == "primary") Environment.getExternalStorageDirectory().absolutePath else "/storage/$volume"
        return if (rest.isEmpty()) base else "$base/$rest"
    }

    /** A picked file copied where the host can read it (a document's content is not a path). */
    private fun copyPicked(uri: Uri): String? = runCatching {
        val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: "picked"
        val dir = File(cacheDir, "host/picked").apply { mkdirs() }
        val file = File(dir, name.replace('/', '_'))
        contentResolver.openInputStream(uri)!!.use { input -> file.outputStream().use { input.copyTo(it) } }
        file.absolutePath
    }.getOrNull()
}
