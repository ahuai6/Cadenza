package app.cadenza

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioMixerAttributes
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import org.json.JSONArray
import org.json.JSONObject
import android.media.AudioAttributes as SystemAudioAttributes

/**
 * Hi-Fi on Android: the songs still play in Media3's player ([NativePlayer]), sent to a USB audio device with the
 * system's mixer set for each song (Android 14's preferred mixer attributes): bit-perfect — the samples reach the
 * device untouched, other apps' sounds held back — where the device's audio HAL offers it for the song's format and
 * rate, else the mixer running at the song's own rate, so nothing is resampled to the phone's usual 48 kHz. Which of
 * the two a song got is reported, as the desktop's core reports exclusive and bit-perfect (docs/records/ANDROID-PLAN.md).
 *
 * The player writes 16-bit PCM for 16-bit sources and 32-bit float for anything finer (DefaultAudioSink with float
 * output): those are the stream formats a mixer is looked for. A HAL that offers bit-perfect only in integer formats
 * wider than 16 bits gets the rate-matched mixer for a high-resolution song: the player cannot write those formats.
 */
@OptIn(UnstableApi::class)
object UsbOutput {
    private const val TAG = "CadenzaUsb"
    private const val ID_PREFIX = "usb:"

    /** What a song's stream was given: the mixer's format (or the device's, on the app's own driver: [UsbDirect], with
     *  its bits and container), and whether it is bit-perfect. */
    data class Applied(
        val rate: Int,
        val encoding: Int,
        val channels: Int,
        val bitPerfect: Boolean,
        val name: String,
        val bits: Int = 0,
        val container: Int = 0,
    )

    private lateinit var audio: AudioManager
    private val main = Handler(Looper.getMainLooper())
    /** the device songs are sent to while Hi-Fi is on (null: the standard output) */
    @Volatile
    var device: AudioDeviceInfo? = null
        private set
    /** the device whose mixer was set last, to clear it again */
    @Volatile
    private var mixerSetOn: AudioDeviceInfo? = null
    @Volatile
    var applied: Applied? = null
        private set
    /** told when a USB output comes or goes */
    var onDevices: (() -> Unit)? = null

    /** The system's attributes for the player's stream (NativePlayer: music, media usage); the mixer is set for these. */
    private val streamAttributes: SystemAudioAttributes = SystemAudioAttributes.Builder()
        .setUsage(SystemAudioAttributes.USAGE_MEDIA)
        .setContentType(SystemAudioAttributes.CONTENT_TYPE_MUSIC)
        .build()

    fun init(context: Context) {
        if (::audio.isInitialized) return
        audio = context.getSystemService(AudioManager::class.java)
        audio.registerAudioDeviceCallback(
            object : AudioDeviceCallback() {
                override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
                    if (added.any(::isUsb)) onDevices?.invoke()
                }

                override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
                    if (removed.none(::isUsb)) return
                    // (the device the app's own driver holds leaves the system's list: it is still Hi-Fi's)
                    if (removed.all(UsbDirect::holds)) return
                    val gone = device?.let { d -> removed.any { it.id == d.id } } == true
                    if (gone) {
                        device = null
                        mixerSetOn = null
                        applied = null
                    }
                    onDevices?.invoke()
                }
            },
            main,
        )
    }

    private fun isUsb(d: AudioDeviceInfo) =
        d.isSink && (d.type == AudioDeviceInfo.TYPE_USB_DEVICE || d.type == AudioDeviceInfo.TYPE_USB_HEADSET)

    /** The USB outputs: the system's, and the one the app's own driver holds (gone from the system's list meanwhile). */
    private fun usbOutputs(): List<AudioDeviceInfo> {
        if (!::audio.isInitialized) return emptyList()
        val all = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter(::isUsb)
        val held = UsbDirect.held
        return if (held == null || all.any { it.id == held.id }) all else listOf(held) + all
    }

    /** Hi-Fi can be chosen: a USB audio output plugged in, and Android 14 or later (the mixer attributes) or the app's
     *  own driver to play it with. */
    fun supported() = usbOutputs().isNotEmpty() &&
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE || UsbDirect.usable())

    /** A stream on the app's own driver: what it got. */
    fun setDirect(a: Applied?) {
        applied = a
    }

    /** The device for a setting's id ("" or one gone: the first USB output). */
    fun pick(id: String): AudioDeviceInfo? {
        val all = usbOutputs()
        return all.firstOrNull { ID_PREFIX + it.id == id } ?: all.firstOrNull()
    }

    /** Hi-Fi on, to `to`, or off (null): the mixer set for the device before is let go. */
    fun use(to: AudioDeviceInfo?) {
        if (to?.id != device?.id) clear()
        device = to
    }

    /** The mixer for a song's stream about to be opened (`format`: the PCM the player hands its sink), on the
     *  playback thread, before the stream exists — the mixer is chosen when a stream opens. */
    fun prepareFor(format: Format) {
        val d = device ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return
        val encoding =
            if (Util.isEncodingHighResolutionPcm(format.pcmEncoding)) AudioFormat.ENCODING_PCM_FLOAT else AudioFormat.ENCODING_PCM_16BIT
        applied = runCatching { choose(d, format.sampleRate, format.channelCount, encoding) }
            .onFailure { Log.w(TAG, "the mixer was not set", it) }
            .getOrNull()
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private fun choose(d: AudioDeviceInfo, rate: Int, channels: Int, encoding: Int): Applied? {
        val offered = audio.getSupportedMixerAttributes(d).filter {
            it.format.sampleRate == rate && it.format.channelCount == channels
        }
        val perfect = offered.firstOrNull {
            it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT && it.format.encoding == encoding
        }
        // (else the mixer at the song's rate: in the stream's own format where there is one, else the finest offered)
        val atRate = perfect ?: offered.filter { it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_DEFAULT }
            .maxByOrNull { if (it.format.encoding == encoding) 100 else resolution(it.format.encoding) }
        if (atRate == null) {
            clear()
            return null
        }
        if (!audio.setPreferredMixerAttributes(streamAttributes, d, atRate)) {
            Log.w(TAG, "the device refused the mixer ${atRate.format}")
            clear()
            return null
        }
        mixerSetOn = d
        val f = atRate.format
        return Applied(f.sampleRate, f.encoding, f.channelCount, atRate === perfect, d.productName.toString())
    }

    /** The mixer let go: the device back to the system's own (on leaving Hi-Fi, or a song it had no mixer for). */
    fun clear() {
        val d = mixerSetOn ?: return
        mixerSetOn = null
        applied = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
            runCatching { audio.clearPreferredMixerAttributes(streamAttributes, d) }
    }

    private fun resolution(encoding: Int) = when (encoding) {
        AudioFormat.ENCODING_PCM_FLOAT, AudioFormat.ENCODING_PCM_32BIT -> 32
        AudioFormat.ENCODING_PCM_24BIT_PACKED -> 24
        AudioFormat.ENCODING_PCM_16BIT -> 16
        else -> 0
    }

    /** A mixer's format as the page's Hi-Fi state reads it (HifiFormat). */
    fun formatJson(a: Applied): JSONObject {
        if (a.bits > 0) {
            return JSONObject()
                .put("rate", a.rate)
                .put("bits", a.bits)
                .put("containerBits", a.container)
                .put("fmt", "s${a.container}")
                .put("ch", a.channels)
                .put("exclusive", true)
        }
        val bits = resolution(a.encoding)
        return JSONObject()
            .put("rate", a.rate)
            .put("bits", if (a.encoding == AudioFormat.ENCODING_PCM_FLOAT) 32 else bits)
            .put("containerBits", if (bits == 24) 24 else bits)
            .put("fmt", if (a.encoding == AudioFormat.ENCODING_PCM_FLOAT) "f32" else "s$bits")
            .put("ch", a.channels)
            .put("exclusive", a.bitPerfect)
    }

    /** The page's Hi-Fi state (HifiHostState): the USB outputs, and what the one in use (or the setting's) can do. */
    fun state(selected: String): JSONObject {
        val ok = supported()
        val list = JSONArray()
        for (d in usbOutputs()) list.put(JSONObject().put("id", ID_PREFIX + d.id).put("name", d.productName.toString()))
        val d = device ?: pick(selected)
        return JSONObject()
            .put("supported", ok)
            .put("processEpoch", 1)
            .put("running", ok)
            .put("devices", list)
            .put("caps", if (ok && d != null) caps(d) else JSONObject.NULL)
            .put("device", JSONObject.NULL)
            .put("error", JSONObject.NULL)
    }

    private fun caps(d: AudioDeviceInfo): JSONObject {
        var rates = d.sampleRates.toSortedSet()
        var perfect = false
        // (the app's own driver: what the device plays, untouched)
        UsbDirect.rates(d)?.let { r ->
            return JSONObject()
                .put("name", d.productName.toString())
                .put("exclusive", true)
                .put("why", JSONObject.NULL)
                .put("rates", JSONArray(r))
                .put("mix", JSONObject.NULL)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val attrs = audio.getSupportedMixerAttributes(d)
            if (attrs.isNotEmpty()) rates = attrs.map { it.format.sampleRate }.toSortedSet()
            perfect = attrs.any { it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT }
        }
        return JSONObject()
            .put("name", d.productName.toString())
            .put("exclusive", perfect)
            .put("why", if (perfect) JSONObject.NULL else "no-bit-perfect")
            .put("rates", JSONArray(rates.toList()))
            .put("mix", JSONObject.NULL)
    }
}
