package app.cadenza

import android.content.Context
import android.os.Build
import android.os.Environment
import android.system.Os
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The host's Node side (android/host, bundled as assets/node/main.cjs), started once in the process — nodejs-mobile
 * cannot start Node twice — and the line to it: a loopback socket this side listens on, which Node opens with the
 * secret given on its command line (android/host/channel.cjs has the frames).
 *
 * The page's frames pass through untouched; answers and messages for the page go to [page]; Node's requests for what
 * only the app can do go to [services]. Frames the page sends before Node has connected wait for it.
 */
object NodeHost {
    private const val TAG = "CadenzaHost"
    /** (Node's own stack wants more than a Java thread's default) */
    private const val NODE_STACK_BYTES = 8L * 1024 * 1024
    /** how long a media request waits for the library to come up before it is answered as missing */
    private const val READY_WAIT_SECONDS = 20L

    init {
        System.loadLibrary("node")
        System.loadLibrary("noderunner")
    }

    @JvmStatic
    private external fun start(args: Array<String>): Int

    /** the page's end: frames for it, posted on the main thread by the activity (null while there is no page) */
    @Volatile
    var page: ((String) -> Unit)? = null

    lateinit var services: HostServices
        private set

    /** the secret Node and the media proxy present */
    val token: String = ByteArray(32).also { SecureRandom().nextBytes(it) }.let {
        Base64.encodeToString(it, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    /** the port the library's files are served on, once it answers */
    @Volatile
    var mediaPort = 0
        private set
    private val ready = CountDownLatch(1)

    private var started = false
    /** every write to Node, in order, off the main thread (Android refuses socket writes there) */
    private val writer = Executors.newSingleThreadExecutor { Thread(it, "host-write") }
    // (both touched only on the writer thread)
    private var out: OutputStreamWriter? = null
    private val pending = mutableListOf<String>()

    /** Start Node and its line, once per process. */
    @Synchronized
    fun ensureStarted(context: Context) {
        if (started) return
        started = true
        val app = context.applicationContext
        services = HostServices(app)
        DeskOverlay.init(app)
        // (IPv4 by name: the loopback address Java picks may be ::1, which Node's 127.0.0.1 does not reach)
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        Thread({ listen(server) }, "host-line").start()
        val script = unpackScript(app)
        // (the canonical path: the library checks its folder is no link, and /data/user/0 is one to /data/data)
        val data = File(app.filesDir, "profile").apply { mkdirs() }.canonicalFile
        File(app.cacheDir, "host").mkdirs()
        Os.setenv("CADENZA_VAULT_KEY", VaultKey.get(app), true)
        // the audio program (native/cadenza-audio: song identity, ALAC, PCM for the analysis), packed as a native
        // library so the system unpacks it where a program may run (app data is not executable)
        val audio = File(app.applicationInfo.nativeLibraryDir, "libcadenza_audio.so")
        if (audio.isFile) Os.setenv("CADENZA_AUDIO_BIN", audio.absolutePath, true)
        else Log.w(TAG, "no audio program in this build")
        val args = arrayOf(
            "node", script.canonicalPath,
            "--port", server.localPort.toString(),
            "--token", token,
            "--data", data.absolutePath,
            "--music", Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC).absolutePath,
            "--videos", Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES).absolutePath,
            "--version", app.packageManager.getPackageInfo(app.packageName, 0).versionName ?: "0",
            "--locale", Locale.getDefault().toLanguageTag(),
            // (the name the listener gave the phone, else its model: shown to another device when settings are sent)
            "--device", android.provider.Settings.Global.getString(app.contentResolver, android.provider.Settings.Global.DEVICE_NAME)
                ?: android.os.Build.MODEL,
        )
        Thread(null, {
            val code = runCatching { start(args) }.getOrElse { Log.e(TAG, "node failed", it); -1 }
            Log.w(TAG, "node ended with $code")
        }, "node", NODE_STACK_BYTES).start()
        Log.i(TAG, "starting on ${Build.MODEL}")
    }

    /** The starter and the bundle, copied out of the APK when the app was installed or updated since (Node reads files,
     *  not assets); the starter is what Node runs (android/host/boot.cjs). */
    private fun unpackScript(context: Context): File {
        val dir = File(context.filesDir, "node").apply { mkdirs() }
        val stamp = File(dir, "stamp")
        val installed = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime.toString()
        if (!stamp.exists() || stamp.readText() != installed) {
            for (name in listOf("boot.cjs", "main.cjs"))
                context.assets.open("node/$name").use { input -> File(dir, name).outputStream().use { input.copyTo(it) } }
            stamp.writeText(installed)
        }
        return File(dir, "boot.cjs")
    }

    private fun listen(server: ServerSocket) {
        val socket: Socket = server.accept()
        server.close()
        socket.tcpNoDelay = true
        val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8), 1 shl 16)
        if (reader.readLine() != token) {
            Log.e(TAG, "the host line was opened without the secret")
            socket.close()
            return
        }
        val stream = OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8)
        writer.execute {
            out = stream
            pending.forEach { writeLine(it) }
            pending.clear()
        }
        while (true) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) continue
            // (only a frame's kind is read here: the page's frames go on as they came)
            val kind = line.substringAfter("\"t\":\"", "").substringBefore('"')
            when (kind) {
                // (an answer to a request the app asked in the page's place — a negative id — stays here)
                "r" -> if (!line.startsWith(OWN_ANSWER)) page?.invoke(line)
                "e" -> page?.invoke(line)
                "q" -> services.handle(JSONObject(line)) { answer -> toNode(answer.toString()) }
                "ready" -> {
                    mediaPort = JSONObject(line).getInt("media")
                    ready.countDown()
                    Log.i(TAG, "library ready, files on $mediaPort")
                }
                "failed" -> Log.e(TAG, "host failed: " + JSONObject(line).optString("e"))
                else -> Log.w(TAG, "unknown frame: ${line.take(80)}")
            }
        }
        Log.w(TAG, "the host line closed")
    }

    /** A request of the page's contract asked by the app itself (the overlay's buttons: desk:op), its answer not wanted. */
    fun ask(channel: String, args: JSONArray) {
        val id = -ownRequests.incrementAndGet()
        toNode(JSONObject().put("t", "i").put("id", id).put("ch", channel).put("a", args).toString())
    }
    private val ownRequests = AtomicInteger()
    private const val OWN_ANSWER = "{\"t\":\"r\",\"id\":-"

    /** A frame for Node: the page's, or an answer to its request (held until Node has connected). */
    fun toNode(frame: String) {
        writer.execute { if (out == null) pending.add(frame) else writeLine(frame) }
    }

    private fun writeLine(frame: String) {
        try {
            out!!.write(frame)
            out!!.write("\n")
            out!!.flush()
        } catch (e: Exception) {
            Log.e(TAG, "write to host failed", e)
        }
    }

    /** The media port once the library answers (0 if it did not in time). */
    fun awaitMedia(): Int {
        ready.await(READY_WAIT_SECONDS, TimeUnit.SECONDS)
        return mediaPort
    }
}
