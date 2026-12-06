package app.cadenza.probe

import android.app.ActivityManager
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioMixerAttributes
import android.os.Build
import android.system.Os
import android.system.OsConstants
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject

/** What the phone itself says: the device, its memory and page size, the WebView in use, and its USB audio outputs. */
object DeviceFacts {
    fun device(context: Context): JSONObject {
        val am = context.getSystemService(ActivityManager::class.java)
        val mem = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
        val webView = WebViewCompat.getCurrentWebViewPackage(context)
        val dm = context.resources.displayMetrics
        return JSONObject()
            .put("manufacturer", Build.MANUFACTURER)
            .put("model", Build.MODEL)
            .put("soc", "${Build.SOC_MANUFACTURER} ${Build.SOC_MODEL}")
            .put("android", Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("abis", JSONArray(Build.SUPPORTED_ABIS.toList()))
            // (nodejs-mobile's released libnode.so is aligned for 4 KB pages: on a 16 KB page device it cannot load)
            .put("pageSize", Os.sysconf(OsConstants._SC_PAGESIZE))
            .put("totalMemMB", mem.totalMem / 1_000_000)
            .put("memoryClassMB", am.memoryClass)
            .put("largeMemoryClassMB", am.largeMemoryClass)
            .put("webView", webView?.let { "${it.packageName} ${it.versionName}" } ?: JSONObject.NULL)
            .put("screen", "${dm.widthPixels}x${dm.heightPixels} @${dm.densityDpi}dpi")
    }

    /** USB audio outputs and, from Android 14, the mixer attributes each supports — bit-perfect among them or not. */
    fun usbAudio(context: Context): JSONObject {
        val audio = context.getSystemService(AudioManager::class.java)
        val usb = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter {
            it.type == AudioDeviceInfo.TYPE_USB_DEVICE || it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        val list = JSONArray()
        for (d in usb) {
            val o = JSONObject()
                .put("name", d.productName.toString())
                .put("type", d.type)
                .put("sampleRates", JSONArray(d.sampleRates.toList()))
                .put("encodings", JSONArray(d.encodings.map(::encodingName)))
                .put("channelCounts", JSONArray(d.channelCounts.toList()))
            if (Build.VERSION.SDK_INT >= 34) {
                val attrs = audio.getSupportedMixerAttributes(d)
                o.put("mixerAttributes", JSONArray(attrs.map(::mixerJson)))
                o.put("bitPerfect", attrs.any { it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT })
            } else {
                o.put("mixerAttributes", "needs Android 14")
            }
            list.put(o)
        }
        return JSONObject()
            .put("usbOutputs", list)
            .put("note", if (usb.isEmpty()) "no USB audio output connected: plug the DAC in and press the button again" else "")
    }

    private fun mixerJson(a: AudioMixerAttributes): JSONObject {
        val f = a.format
        return JSONObject()
            .put("behavior", if (a.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT) "bit-perfect" else "default")
            .put("encoding", encodingName(f.encoding))
            .put("sampleRate", f.sampleRate)
            .put("channels", f.channelCount)
    }

    private fun encodingName(e: Int): String = when (e) {
        AudioFormat.ENCODING_PCM_16BIT -> "pcm16"
        AudioFormat.ENCODING_PCM_24BIT_PACKED -> "pcm24"
        AudioFormat.ENCODING_PCM_32BIT -> "pcm32"
        AudioFormat.ENCODING_PCM_FLOAT -> "float"
        AudioFormat.ENCODING_PCM_8BIT -> "pcm8"
        else -> "encoding $e"
    }
}
