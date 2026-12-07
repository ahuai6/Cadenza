package app.cadenza

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaScannerConnection
import android.net.ConnectivityManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.Inet4Address
import java.util.concurrent.Executors

/**
 * What the host's Node side asks of the app (android/host: electron.cjs and main.cjs): the system's pickers, pictures
 * decoded and made smaller, an address opened in the browser. Each request is answered once, from a worker thread;
 * what needs the screen goes to the activity ([picker]).
 */
class HostServices(private val context: Context) {
    private val work = Executors.newFixedThreadPool(2)

    /** the activity's pickers, while there is one on screen */
    @Volatile
    var picker: Picker? = null

    interface Picker {
        /** A folder (its path in shared storage) or files (copies the host can read); null when the listener cancels. */
        fun open(directory: Boolean, multiple: Boolean, mimeTypes: List<String>, done: (List<String>?) -> Unit)
    }

    fun handle(frame: JSONObject, reply: (JSONObject) -> Unit) {
        val id = frame.getInt("id")
        val op = frame.getString("op")
        val args = frame.optJSONArray("a") ?: JSONArray()
        val ok = { v: Any? -> reply(JSONObject().put("t", "a").put("id", id).put("ok", true).put("v", v ?: JSONObject.NULL)) }
        val fail = { why: String -> reply(JSONObject().put("t", "a").put("id", id).put("ok", false).put("e", why)) }
        work.execute {
            try {
                when (op) {
                    "dialog:open" -> {
                        val o = args.optJSONObject(0) ?: JSONObject()
                        val p = picker ?: return@execute ok(null)
                        p.open(o.optBoolean("directory"), o.optBoolean("multiple"), mimeTypes(o.optJSONArray("filters"))) {
                            ok(it?.let(::JSONArray))
                        }
                    }
                    // (exports go through the system's picker in a later stage of the port)
                    "dialog:save" -> ok(null)
                    "picture:readable" -> ok(bounds(bytes(args.get(0))) != null)
                    "picture:shrink" -> ok(shrink(bytes(args.get(0)), args.getInt(1))?.let(::binary))
                    "open-url" -> {
                        val url = args.getString(0)
                        if (!url.startsWith("https://")) return@execute fail("only https addresses are opened")
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                        ok(true)
                    }
                    // the lyrics over other apps: their setting, and the lines as they come (DeskOverlay)
                    "desk:sync" -> {
                        DeskOverlay.sync(args.getJSONObject(0))
                        ok(null)
                    }
                    "desk:feed" -> {
                        DeskOverlay.feed(args.get(0).toString())
                        ok(null)
                    }
                    // an export put in place: into the media index, so the gallery and other apps see it
                    "media-scan" -> MediaScannerConnection.scanFile(context, arrayOf(args.getString(0)), null) { _, uri ->
                        ok(uri?.toString())
                    }
                    // Hi-Fi: the USB outputs and what the setting's one can do (UsbOutput; the page's AudioApi.state)
                    "hifi:state" -> ok(UsbOutput.state(args.optString(0, "")))
                    // backup and sync (electron/prefs-share.cjs): this phone's IPv4 networks, and Wi-Fi's multicast lock
                    // held while it waits to be found
                    "net:addresses" -> ok(addresses())
                    "net:listening" -> {
                        listening(args.optBoolean(0))
                        ok(null)
                    }
                    // (the system's media controls follow the app's own player, PlaybackService; the theme needs nothing)
                    "playing", "theme" -> ok(null)
                    else -> fail("'$op' is not available on Android yet")
                }
            } catch (e: Exception) {
                Log.e("CadenzaHost", "request $op failed", e)
                fail(e.toString())
            }
        }
    }

    /** The IPv4 addresses of the networks the phone is on, with their prefix lengths. */
    private fun addresses(): JSONArray {
        val out = JSONArray()
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return out
        for (network in cm.allNetworks) {
            val props = cm.getLinkProperties(network) ?: continue
            for (a in props.linkAddresses) {
                val ip = a.address
                if (ip is Inet4Address && !ip.isLoopbackAddress)
                    out.put(JSONObject().put("address", ip.hostAddress).put("prefix", a.prefixLength))
            }
        }
        return out
    }

    private var multicast: WifiManager.MulticastLock? = null

    /** Broadcasts reach the app only while it holds Wi-Fi's multicast lock (many phones filter them otherwise). */
    @Synchronized
    private fun listening(on: Boolean) {
        if (on && multicast == null) {
            val wifi = context.applicationContext.getSystemService(WifiManager::class.java) ?: return
            multicast = wifi.createMulticastLock("cadenza-share").apply {
                setReferenceCounted(false)
                acquire()
            }
        } else if (!on) {
            multicast?.release()
            multicast = null
        }
    }

    /** the MIME types a desktop filter's extensions stand for (an empty list: anything) */
    private fun mimeTypes(filters: JSONArray?): List<String> {
        val out = mutableSetOf<String>()
        for (i in 0 until (filters?.length() ?: 0)) {
            val ext = filters!!.getJSONObject(i).optJSONArray("extensions") ?: continue
            for (j in 0 until ext.length()) {
                when (ext.getString(j).lowercase()) {
                    "jpg", "jpeg", "png", "webp" -> out.add("image/*")
                    "lrc", "ttml", "txt", "yrc", "krc", "qrc", "srt", "json" -> out.add("*/*")
                    else -> out.add("audio/*")
                }
            }
        }
        return if ("*/*" in out) emptyList() else out.toList()
    }

    /** a binary value as the line carries it ({"\u0001": kind, b: base64}) */
    private fun bytes(v: Any): ByteArray = Base64.decode((v as JSONObject).getString("b"), Base64.DEFAULT)

    private fun binary(data: ByteArray) =
        JSONObject().put("\u0001", "u8").put("b", Base64.encodeToString(data, Base64.NO_WRAP))

    private fun bounds(data: ByteArray): Pair<Int, Int>? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, o)
        return if (o.outWidth > 0 && o.outHeight > 0) o.outWidth to o.outHeight else null
    }

    /** The picture as a JPEG at most `w` wide (the desktop's nativeImage resize at quality 86); null: not a picture. */
    private fun shrink(data: ByteArray, w: Int): ByteArray? {
        val (width, height) = bounds(data) ?: return null
        // (decoded at the largest power-of-two step still at least as wide as asked, then scaled smoothly)
        var sample = 1
        while (width / (sample * 2) >= w) sample *= 2
        val decoded = BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return null
        val ww = minOf(w, decoded.width)
        val hh = maxOf(1, Math.round(decoded.height.toDouble() * ww / decoded.width).toInt())
        val scaled = if (ww == decoded.width) decoded else Bitmap.createScaledBitmap(decoded, ww, hh, true)
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 86, out)
        if (scaled !== decoded) scaled.recycle()
        decoded.recycle()
        return out.toByteArray()
    }
}
