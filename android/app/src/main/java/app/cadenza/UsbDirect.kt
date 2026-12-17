package app.cadenza

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.ForwardingAudioOutputProvider
import org.json.JSONArray
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.math.pow

/**
 * Hi-Fi's own path to a USB DAC (docs/records/USB-DIRECT.md): the app drives the device itself (native/usb-direct,
 * isochronous transfers over usbdevfs on the connection opened here), so the samples reach it untouched on any phone,
 * not only where the system's audio HAL offers a bit-perfect mixer ([UsbOutput]).
 *
 * Media3 keeps decoding, gapless joins, timing, audio focus and the media session: only its audio output changes
 * ([Provider], an AudioOutputProvider). While the app holds the device the system's own driver is detached from it, so
 * its sounds and other apps' do not reach the DAC; the device is given back whenever the player stops (the space's
 * listening without headphones plays through the system again) and on leaving Hi-Fi.
 *
 * Bit for bit or not at all (5.0.3, the listener's decision on audit D02): a device with no volume control of its own
 * is not held (its samples would have to carry the volume), and a song the device cannot take as it is — its rate, its
 * bits — is not played on it. Either way the page is told why ([refusal]) and suggests the standard output. The volume
 * is the DAC's own; the phone's volume keys keep working: the system's music volume is followed.
 */
@OptIn(UnstableApi::class)
object UsbDirect {
    private const val TAG = "CadenzaUsbDirect"
    private const val PERMISSION = "app.cadenza.USB_PERMISSION"
    /** how long after the player stops the device is kept, so a song after the next is not a detach and attach */
    private const val RELEASE_AFTER_MS = 1500L
    /** the system's lowest music volume step above silence, as a level (dB) */
    private const val FLOOR_DB = -50.0

    private val loaded = runCatching { System.loadLibrary("cadenza_usb") }
        .onFailure { Log.w(TAG, "no USB driver library", it) }
        .isSuccess

    @JvmStatic private external fun nOpen(fd: Int, desc: ByteArray): Long
    @JvmStatic private external fun nLastError(): String
    @JvmStatic private external fun nFormats(h: Long): String
    @JvmStatic private external fun nChoose(h: Long, rate: Int, enc: Int): String
    @JvmStatic private external fun nStart(h: Long, rate: Int, ch: Int, enc: Int): Int
    @JvmStatic private external fun nError(h: Long): String
    @JvmStatic private external fun nWrite(h: Long, buf: ByteBuffer, off: Int, len: Int): Int
    @JvmStatic private external fun nDrain(h: Long): Boolean
    @JvmStatic private external fun nPlay(h: Long, on: Boolean)
    @JvmStatic private external fun nVolume(h: Long, gain: Float): Boolean
    @JvmStatic private external fun nFlush(h: Long)
    @JvmStatic private external fun nHalt(h: Long)
    @JvmStatic private external fun nPlayedUs(h: Long): Long
    @JvmStatic private external fun nQueued(h: Long): Int
    @JvmStatic private external fun nCapacity(h: Long): Int
    @JvmStatic private external fun nUnderruns(h: Long): Int
    @JvmStatic private external fun nClose(h: Long)

    private lateinit var app: Context
    private lateinit var usb: UsbManager
    private lateinit var audio: AudioManager
    private val main = Handler(Looper.getMainLooper())

    /** Every call on the handle goes through this lock: the handle is freed under it, never while in use. */
    private val lock = Any()
    private var handle = 0L
    private var conn: UsbDeviceConnection? = null
    private var claimed: List<UsbInterface> = emptyList()
    /** the system's view of the device held (gone from its list while held): the player still routes to it */
    @Volatile
    var held: AudioDeviceInfo? = null
        private set
    /** the device's own volume control took the last volume */
    @Volatile
    private var hardwareVolume = false
    /** the player's volume (the page's volume, a fade), and the system's music volume as a gain */
    @Volatile
    private var playerGain = 1f
    @Volatile
    private var systemGain = 1f
    private var output: Output? = null
    private val releaseLater = Runnable { release() }
    /** why the last hold or stream was refused ("volume": no volume of its own; "inexact": the song is not one the
     *  device takes as it is; "denied": no permission; "unsupported": not a device the driver plays), until read */
    @Volatile
    var refusal: String? = null
    /** told when the device is held or given back (the page's Hi-Fi state follows) */
    var onChange: (() -> Unit)? = null

    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        usb = app.getSystemService(UsbManager::class.java)
        audio = app.getSystemService(AudioManager::class.java)
        systemGain = systemVolume()
        app.contentResolver.registerContentObserver(
            Settings.System.CONTENT_URI,
            true,
            object : ContentObserver(main) {
                override fun onChange(selfChange: Boolean) {
                    val g = systemVolume()
                    if (g != systemGain) {
                        systemGain = g
                        applyVolume()
                    }
                }
            },
        )
    }

    /** The driver can be used: its library is in the app and there is a USB audio device to drive. */
    fun usable(): Boolean = loaded && ::usb.isInitialized && (held != null || audioDevices().isNotEmpty())

    fun holds(d: AudioDeviceInfo?): Boolean = d != null && held?.id == d.id

    private fun audioDevices(): List<UsbDevice> = usb.deviceList.values.filter { d ->
        (0 until d.interfaceCount).any { d.getInterface(it).interfaceClass == UsbConstants.USB_CLASS_AUDIO }
    }

    /** The USB device behind the system's audio output (by its name where there are several). */
    private fun deviceFor(d: AudioDeviceInfo): UsbDevice? {
        val all = audioDevices()
        if (all.size <= 1) return all.firstOrNull()
        val name = d.productName.toString()
        return all.firstOrNull { it.productName == name } ?: all.firstOrNull()
    }

    /**
     * Hold `to` for Hi-Fi. `done(null)` once held — at once where the listener has already allowed the app the device,
     * else after the system asks them; `done(why)` when it is not held (see [refusal] for the reasons).
     */
    fun hold(to: AudioDeviceInfo, done: (String?) -> Unit) {
        main.removeCallbacks(releaseLater)
        if (holds(to)) return done(null)
        release()
        if (!loaded) return done("unsupported")
        val dev = deviceFor(to) ?: return done("unsupported")
        if (usb.hasPermission(dev)) return done(open(dev, to))
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                app.unregisterReceiver(this)
                val ok = i.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                done(if (ok) open(dev, to) else "denied")
            }
        }
        val filter = IntentFilter(PERMISSION)
        if (android.os.Build.VERSION.SDK_INT >= 33) app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else app.registerReceiver(receiver, filter)
        // (the system fills in the device and the answer: the intent must be mutable, and only this app's)
        val intent = Intent(PERMISSION).setPackage(app.packageName)
        usb.requestPermission(dev, PendingIntent.getBroadcast(app, 0, intent, PendingIntent.FLAG_MUTABLE))
    }

    /** Take the device: null when held, else why not. */
    private fun open(dev: UsbDevice, info: AudioDeviceInfo): String? {
        val c = usb.openDevice(dev) ?: return "unsupported"
        val audioIfaces = (0 until dev.interfaceCount).map(dev::getInterface)
            .filter { it.interfaceClass == UsbConstants.USB_CLASS_AUDIO }
        // (force: the system's audio driver is detached from each interface)
        val got = audioIfaces.filter { c.claimInterface(it, true) }
        val raw = c.rawDescriptors
        val h = if (got.isNotEmpty() && raw != null) nOpen(c.fileDescriptor, raw) else 0L
        if (h == 0L) {
            Log.w(TAG, "the device was not taken: ${if (got.isEmpty()) "no interface claimed" else nLastError()}")
            got.forEach { c.releaseInterface(it) }
            c.close()
            return "unsupported"
        }
        synchronized(lock) {
            handle = h
            conn = c
            claimed = got
            held = info
        }
        applyVolume()
        // (no volume of its own: the samples would have to carry it — given back at once)
        if (!hardwareVolume) {
            Log.i(TAG, "${dev.productName} has no volume of its own: not held")
            release()
            return "volume"
        }
        Log.i(TAG, "holding ${dev.productName}: ${nFormats(h)}")
        main.post { onChange?.invoke() }
        return null
    }

    /** The player stopped: the device given back soon after, unless Hi-Fi plays again first. */
    fun releaseSoon() {
        if (held == null) return
        main.removeCallbacks(releaseLater)
        main.postDelayed(releaseLater, RELEASE_AFTER_MS)
    }

    /** The device given back to the system now: streaming stopped, the interfaces let go and the system's driver on
     *  them again (nClose). */
    fun release() {
        main.removeCallbacks(releaseLater)
        synchronized(lock) {
            val h = handle
            if (h == 0L) return
            nHalt(h)
            claimed.forEach { runCatching { conn?.releaseInterface(it) } }
            nClose(h)
            conn?.close()
            handle = 0L
            conn = null
            claimed = emptyList()
            held = null
            hardwareVolume = false
        }
        Log.i(TAG, "the device is the system's again")
        main.post { onChange?.invoke() }
    }

    private fun systemVolume(): Float {
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val at = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        if (at <= 0) return 0f
        // (the steps as levels from the floor to full, as the system's own volume curve runs)
        return 10.0.pow(FLOOR_DB * (1 - at.toDouble() / max) / 20).toFloat()
    }

    private fun applyVolume() {
        synchronized(lock) {
            if (handle != 0L) hardwareVolume = nVolume(handle, playerGain * systemGain)
        }
    }

    /** What a song's stream gets on the device (the page's Hi-Fi format), for a stream of `rate` in `encoding`. */
    fun appliedFor(rate: Int, encoding: Int): UsbOutput.Applied? {
        val e = code(encoding) ?: return null
        val j = synchronized(lock) { if (handle == 0L) "" else nChoose(handle, rate, e) }
        if (j.isEmpty()) return null
        val a = JSONArray(j)
        val (devRate, bits, bytes) = Triple(a.getInt(0), a.getInt(1), a.getInt(2))
        // (untouched: only a song the device takes as it is is chosen, and the volume is the device's — the samples are
        // never scaled)
        val sourceBits = when (e) { 16 -> 16; 32 -> 32; else -> 24 }
        val exact = devRate == rate && bits >= sourceBits && hardwareVolume
        return UsbOutput.Applied(devRate, encoding, 2, exact, held?.productName?.toString() ?: "", bits, bytes * 8)
    }

    /** Media3's encoding as the driver's code (16, 24, 32, or 0x46 for float). */
    private fun code(encoding: Int): Int? = when (encoding) {
        C.ENCODING_PCM_16BIT -> 16
        C.ENCODING_PCM_24BIT -> 24
        C.ENCODING_PCM_32BIT -> 32
        C.ENCODING_PCM_FLOAT -> 0x46
        else -> null
    }

    /**
     * Media3's audio outputs: songs bound for the device held go to the driver, everything else to the system's own
     * (`base`). Which one a stream gets is decided as it is configured, by the device the player routes to.
     */
    class Provider(base: AudioOutputProvider) : ForwardingAudioOutputProvider(base) {
        /** the last configuration was for the driver (configure and then open come in turn, on the playback thread) */
        @Volatile
        private var direct = false

        private fun wants(f: AudioOutputProvider.FormatConfig): Boolean =
            holds(f.preferredDevice) && code(f.format.pcmEncoding) != null && f.format.channelCount in 1..2

        override fun getFormatSupport(f: AudioOutputProvider.FormatConfig): AudioOutputProvider.FormatSupport =
            if (wants(f)) AudioOutputProvider.FormatSupport.Builder()
                .setFormatSupportLevel(AudioOutputProvider.FORMAT_SUPPORTED_DIRECTLY).build()
            else super.getFormatSupport(f)

        override fun getOutputConfig(f: AudioOutputProvider.FormatConfig): AudioOutputProvider.OutputConfig {
            direct = wants(f)
            if (!direct) return super.getOutputConfig(f)
            val fmt = f.format
            return AudioOutputProvider.OutputConfig.Builder()
                .setEncoding(fmt.pcmEncoding)
                .setSampleRate(fmt.sampleRate)
                .setChannelMask(Util.getAudioTrackChannelConfig(fmt.channelCount))
                .setAudioAttributes(f.audioAttributes)
                .setAudioSessionId(f.audioSessionId)
                .setBufferSize(fmt.sampleRate / 4 * Util.getPcmFrameSize(fmt.pcmEncoding, fmt.channelCount))
                .build()
        }

        override fun getAudioOutput(c: AudioOutputProvider.OutputConfig): AudioOutput {
            if (!direct) return super.getAudioOutput(c)
            val enc = code(c.encoding) ?: throw AudioOutputProvider.InitializationException()
            val ch = Integer.bitCount(c.channelMask).coerceIn(1, 2)
            val rate = synchronized(lock) {
                if (handle == 0L) 0 else nStart(handle, c.sampleRate, ch, enc).also {
                    if (it == 0) {
                        val why = nError(handle)
                        Log.w(TAG, "no stream: $why")
                        refusal = if (why.startsWith("inexact")) "inexact" else "unsupported"
                    }
                }
            }
            if (rate == 0) throw AudioOutputProvider.InitializationException()
            return Output(c).also { output = it }
        }
    }

    /** One stream on the device, as Media3's player drives an AudioTrack. */
    private class Output(private val config: AudioOutputProvider.OutputConfig) : AudioOutput {
        private val listeners = CopyOnWriteArraySet<AudioOutput.Listener>()
        /** a copy of a buffer that is not direct (the driver reads direct memory) */
        private var scratch: ByteBuffer? = null
        private var ending = false
        private var released = false

        private inline fun <T> on(failed: T, f: (Long) -> T): T = synchronized(lock) {
            if (released || handle == 0L || output !== this) failed else f(handle)
        }

        override fun play() = on(Unit) { nPlay(it, true) }
        override fun pause() = on(Unit) { nPlay(it, false) }

        override fun write(buffer: ByteBuffer, encodedAccessUnitCount: Int, presentationTimeUs: Long): Boolean {
            ending = false
            val n = buffer.remaining()
            if (n == 0) return true
            val taken = on(0) { h ->
                if (buffer.isDirect) nWrite(h, buffer, buffer.position(), n)
                else {
                    val s = scratch?.takeIf { it.capacity() >= n } ?: ByteBuffer.allocateDirect(n).also { scratch = it }
                    s.clear()
                    s.put(buffer.duplicate())
                    nWrite(h, s, 0, n)
                }
            }
            buffer.position(buffer.position() + taken)
            return !buffer.hasRemaining()
        }

        override fun flush() = on(Unit) { nFlush(it) }

        /** The end of the stream: the resampler's last part played out (handed on until it is all queued). */
        override fun stop() {
            ending = true
            on(Unit) { nDrain(it) }
        }

        override fun release() {
            synchronized(lock) {
                if (!released && handle != 0L && output === this) nHalt(handle)
                released = true
                if (output === this) output = null
            }
            listeners.forEach { it.onReleased() }
        }

        override fun setVolume(volume: Float) {
            playerGain = volume.coerceIn(0f, 1f)
            applyVolume()
        }

        override fun isOffloadedPlayback() = false
        override fun getAudioSessionId() = config.audioSessionId
        override fun getSampleRate() = config.sampleRate
        override fun getBufferSizeInFrames(): Long = on(0L) { nCapacity(it).toLong() }

        override fun getPositionUs(): Long {
            // (a stream ending: what the resampler held is queued as room comes)
            if (ending) on(Unit) { nDrain(it) }
            return on(0L) { nPlayedUs(it) }
        }

        override fun getPlaybackParameters(): PlaybackParameters = PlaybackParameters.DEFAULT
        override fun setPlaybackParameters(p: PlaybackParameters) {}
        override fun isStalled() = false
        override fun addListener(l: AudioOutput.Listener) { listeners.add(l) }
        override fun removeListener(l: AudioOutput.Listener) { listeners.remove(l) }
        override fun setOffloadDelayPadding(delayInFrames: Int, paddingInFrames: Int) {}
        override fun setOffloadEndOfStream() {}
        override fun attachAuxEffect(effectId: Int) {}
        override fun setAuxEffectSendLevel(level: Float) {}
        override fun setPreferredDevice(device: AudioDeviceInfo?) {}

        override fun canReuseAudioOutput(
            old: AudioOutputProvider.OutputConfig,
            format: AudioOutputProvider.FormatConfig,
            next: AudioOutputProvider.OutputConfig,
        ) = old == next && holds(format.preferredDevice) && on(false) { true }
    }

    /** The rates the device held plays (null: `d` is not held). */
    fun rates(d: AudioDeviceInfo): List<Int>? {
        if (!holds(d)) return null
        val j = synchronized(lock) { if (handle == 0L) "" else nFormats(handle) }
        if (j.isEmpty()) return null
        val f = org.json.JSONObject(j).getJSONArray("formats")
        return (0 until f.length()).map { f.getJSONArray(it).getInt(0) }.distinct().sorted()
    }

    /** Underruns so far (diagnostics). */
    fun underruns(): Int = synchronized(lock) { if (handle == 0L) 0 else nUnderruns(handle) }
    fun queued(): Int = synchronized(lock) { if (handle == 0L) 0 else nQueued(handle) }
}
