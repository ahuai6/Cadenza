package app.cadenza

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.WindowManager
import android.window.OnBackInvokedDispatcher
import android.webkit.WebView
import android.widget.FrameLayout
import java.io.File

/**
 * The app's one screen: it shows the page (PageHost, which outlives it) and the system's pickers for the host. Node and
 * the player are started with the first screen and outlive it too (NodeHost, NativePlayer).
 */
class MainActivity : Activity(), HostServices.Picker {
    companion object {
        private const val PICK = 1
        private const val ASK_AUDIO = 2
        private const val ASK_NOTIFY = 3
        private const val PREFS = "asked"
        private const val NOTIFY_ASKED = "notifications"
        /** the screen in front, if any: the one that can ask the listener for a permission */
        private var front: java.lang.ref.WeakReference<MainActivity>? = null

        /** Asked once ever, as the first song plays (NativePlayer): the notifications the playing song's controls are
         *  shown in. Not at the first launch, where nothing yet says what it is for; never again once answered. */
        fun askNotificationsOnce() {
            val screen = front?.get() ?: return
            if (Build.VERSION.SDK_INT < 33) return
            screen.runOnUiThread {
                if (screen.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return@runOnUiThread
                val prefs = screen.getSharedPreferences(PREFS, MODE_PRIVATE)
                if (prefs.getBoolean(NOTIFY_ASKED, false)) return@runOnUiThread
                prefs.edit().putBoolean(NOTIFY_ASKED, true).apply()
                screen.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), ASK_NOTIFY)
            }
        }
    }

    private lateinit var root: FrameLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NodeHost.ensureStarted(this)
        NodeHost.services.picker = this
        NativePlayer.ensure(this)
        WebView.setWebContentsDebuggingEnabled(BuildConfigFlags.debuggable(this))
        // (the page draws under the system's bars, given their room: SystemBars)
        root = FrameLayout(this)
        setContentView(root)
        // (turned, the window crossfades into the other way round; the page then plays the move between its two forms
        // itself: src/app/turn.ts)
        // (and the window takes the whole screen, a camera's cut-out included, from the first launch: left to the
        // system's default before Android 15, the cut-out's strip was a black band — along the top when the status bar
        // is hidden over the playing page, along the side on its side — and some phones keep that per app until it is
        // changed in their settings; SystemBars keeps the page's content clear of it)
        window.attributes = window.attributes.apply {
            rotationAnimation = WindowManager.LayoutParams.ROTATION_ANIMATION_CROSSFADE
            layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        }
        SystemBars.attach(this, root)
        PageHost.attach(this, root)
        // (from Android 16 on, the system no longer calls onBackPressed for an app made for it: the back comes here)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { back() }
    }

    override fun onStart() {
        super.onStart()
        NativePlayer.visible = true
        PageHost.shown()
    }

    override fun onStop() {
        NativePlayer.visible = false
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        front = java.lang.ref.WeakReference(this)
    }

    override fun onPause() {
        if (front?.get() === this) front = null
        super.onPause()
    }

    // (the page is not ended with the screen: PageHost keeps it, playing on)
    override fun onDestroy() {
        if (NodeHost.services.picker === this) NodeHost.services.picker = null
        SystemBars.detach(this)
        PageHost.detach(root)
        super.onDestroy()
    }

    // (back is the page's first, one step as Esc takes it; with nowhere to go back to, the app goes to the background as
    // it is, playing on — not ended)
    private fun back() = PageHost.back { moveTaskToBack(true) }

    @Deprecated("Activity's own back handling, where the system still calls it")
    override fun onBackPressed() = back()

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
