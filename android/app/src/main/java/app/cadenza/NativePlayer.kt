package app.cadenza

import android.content.Context
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.audiofx.LoudnessEnhancer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.AudioTrackAudioOutputProvider
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.mp3.Mp3Extractor
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.roundToInt

/**
 * The standard output on Android (src/app/playback/native-out.ts is the page's side): the songs play in Media3's
 * player, in the app, not in the page — on through the lock screen and with the page out of sight, with the system's
 * media controls, audio focus and headphones ([PlaybackService]). The page keeps the queue and decides: it opens a song
 * (load), chains the next one after it (queue: Media3 plays it on without a gap), plays, pauses and seeks; this side
 * reports where the song is (pos, a few times a second, with its level for the picture) and what happened (ready,
 * joined, ended, error). The system's controls do not act on the player: they are passed to the page as commands, so
 * the page's state stays the only one (PageCommands).
 *
 * Hi-Fi is the same player sent to a USB audio device, the system's mixer set for each song ([UsbOutput]): a song
 * loaded with `hifi` (the setting's device) goes there, and what its stream got is reported (format).
 *
 * Messages are JSON strings over the page's `cadenzaPlayer` object (androidx.webkit addWebMessageListener), only on the
 * main thread, where the player lives.
 */
@OptIn(UnstableApi::class)
object NativePlayer {
    private const val TAG = "CadenzaPlayer"
    /** how often the position is reported while the page is on screen, and while it is not (ms) */
    private const val REPORT_MS = 50L
    private const val REPORT_HIDDEN_MS = 1000L
    /** a level this low is silence (dB, as the page's meter reads it) */
    private const val SILENT_DB = -120.0
    /** the most the balance raises a song (mB: +12 dB, as on the desktop) */
    private const val MAX_BOOST_MB = 1200
    /** how long Media3's position may stand still while the song plays before it is carried on by the clock (ms: the
     *  emulator renews it every 250) */
    private const val STUCK_MS = 500L
    /** how long the player ignores "becoming noisy" after the app takes or gives back a DAC */
    private const val NOISY_HOLD_MS = 2000L
    /** how long the page has to carry out a media control before the player does what it can itself */
    /** how long the page has to move to another song for the media controls' next or previous before the player does */
    private const val PAGE_GRACE_MS = 1200L
    /** how long a stopped song is held, silent, for the next one to take its place (ms) */
    private const val CLEAR_AFTER_MS = 800L
    /** a place this close to where the song stands is where it stands (s) */
    private const val RESUME_SLACK_S = 0.25
    /** how far from the asked place the song may stand before a seek the page did not carry out is made here (s) */
    private const val SEEK_SLACK_S = 1.0

    /** One song the page opened: its sequence number (the page's), its volume balance, the seconds it fades out over
     *  at its end (0: none, it runs on into the next of its album). */
    private class Song(val seq: Int, var balance: Float, val fade: Double)

    private lateinit var app: Context
    lateinit var exo: ExoPlayer
        private set
    private val main = Handler(Looper.getMainLooper())
    private val songs = HashMap<Int, Song>()
    /** the page's end, from its latest message (null until it has sent one) */
    private var page: JavaScriptReplyProxy? = null
    /** the song whose readiness was told (each is told once) */
    private val told = HashSet<Int>()
    /** the page's run of the song playing: reports carry it, so the page drops the ones from before a seek */
    private var epoch = 0
    /** the page's volume (0 when muted) */
    private var volume = 1f
    @Volatile
    private var levelDb = SILENT_DB
    /** the gain above unity a song's balance asks for, on the player's audio session (null until one is asked for) */
    private var boost: LoudnessEnhancer? = null
    private var boostSession = C.AUDIO_SESSION_ID_UNSET
    private var boostMb = 0
    private var serviceStarted = false
    /** how much audio the sink has taken, in all (µs of it, counted on the playback thread) */
    private val writtenUs = AtomicLong()
    /** Media3's position as it last changed, when, and how much audio the sink had taken by then */
    private var stillRaw = -1L
    private var stillAt = 0L
    private var stillWritten = 0L
    private var warnedStill = false
    /** Media3's position has gone forward since the song last started playing (its start's own wait is not a stall) */
    private var moved = false

    /** the activity is on screen: positions come often, for the picture */
    var visible = true
        set(v) {
            field = v
            if (v) report()
            // (the lyrics over other apps show only while the app is out of sight)
            DeskOverlay.update()
        }

    fun ensure(context: Context) {
        if (::exo.isInitialized) return
        app = context.applicationContext
        UsbOutput.init(app)
        UsbDirect.init(app)
        // (a USB output plugged in or out, or held and given back by the app's own driver: the page asks again what
        // Hi-Fi can do)
        UsbOutput.onDevices = { tell(JSONObject().put("e", "devices")) }
        UsbDirect.onChange = { tell(JSONObject().put("e", "devices")) }
        // (float output: a 24-bit song reaches the system as 32-bit float, not cut to 16 bits; 16-bit songs stay 16-bit)
        val renderers = object : DefaultRenderersFactory(app) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioOutputPlaybackParams: Boolean,
            ): AudioSink = Sink(
                DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(true)
                    // (songs bound for a DAC the app drives itself go to its driver: UsbDirect)
                    .setAudioOutputProvider(UsbDirect.Provider(AudioTrackAudioOutputProvider.Builder(context).build()))
                    .build(),
            )
        }
        // (the library's files from the host's media server, as the page's own come: MediaProxy)
        val http = DefaultHttpDataSource.Factory().setDefaultRequestProperties(mapOf("x-cadenza-token" to NodeHost.token))
        // (an MP3 seeks to where it says, from an index of its frames, not a guess from its average bitrate: the lyrics
        // and the picture go by the time it reports)
        val extractors = DefaultExtractorsFactory().setMp3ExtractorFlags(Mp3Extractor.FLAG_ENABLE_INDEX_SEEKING)
        exo = ExoPlayer.Builder(app, renderers)
            .setMediaSourceFactory(DefaultMediaSourceFactory(http, extractors))
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
                /* handleAudioFocus = */ true,
            )
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()
        exo.addListener(events)
    }

    /* ---------- the page's commands ---------- */

    fun fromPage(data: String, reply: JavaScriptReplyProxy) {
        page = reply
        val o = runCatching { JSONObject(data) }.getOrNull() ?: return
        val seq = o.optInt("seq", -1)
        try {
            val op = o.optString("op")
            if (op != "play" && op != "gain") tookPlayAt = null
            when (op) {
                // a page that has just started knows of nothing playing: nothing plays on that it cannot stop
                "hello" -> {
                    main.removeCallbacks(clearLater)
                    clear()
                    UsbDirect.release()
                }
                "load" -> load(o, seq)
                "direct" -> setDirect(o.optBoolean("on"))
                "queue" -> queue(o, seq)
                "play" -> play(o, seq)
                "pause" -> if (seq == current()) exo.pause()
                "stop" -> stop(seq)
                "gain" -> {
                    volume = o.optDouble("g", 1.0).toFloat()
                    songs[seq]?.balance = o.optDouble("balance", 1.0).toFloat()
                    applyVolume()
                }
                else -> Log.w(TAG, "unknown command: ${data.take(80)}")
            }
        } catch (e: Exception) {
            Log.e(TAG, "command failed: ${data.take(80)}", e)
            tell(JSONObject().put("e", "error").put("seq", seq).put("msg", e.toString()))
        }
    }

    /** The output for what follows: Hi-Fi to the setting's USB device (`id`; "" the first), or the standard (null);
     *  `direct`: Hi-Fi on the app's own driver ([UsbDirect]) where the device allows it. */
    private fun useHifi(id: String?, direct: Boolean, seq: Int): Boolean {
        val to = id?.let { UsbOutput.pick(it) }
        if (id != null && to == null) {
            tell(JSONObject().put("e", "error").put("seq", seq).put("msg", "no USB output"))
            return false
        }
        if (to == null || !direct) UsbDirect.release()
        if (to?.id != UsbOutput.device?.id) {
            UsbOutput.use(to)
            exo.setPreferredAudioDevice(to)
        }
        if (to != null && direct && !UsbDirect.holds(to)) {
            quietly {
                UsbDirect.hold(to) { why ->
                    if (UsbOutput.device?.id != to.id) return@hold
                    // (held after the system asked the listener: the stream opened meanwhile moves over)
                    if (why == null) reroute(to)
                    // (not held: nothing plays on the device another way — the page says why and suggests the standard
                    // output; 5.0.3, audit D02)
                    else refuse(why)
                }
            }
        }
        return true
    }

    /** The stream moved to the output chosen for `to` now (Media3 configures it again: the driver's or the system's). */
    private fun reroute(to: AudioDeviceInfo?) {
        exo.setPreferredAudioDevice(null)
        exo.setPreferredAudioDevice(to)
    }

    /** The app's own driver refused (see [UsbDirect.refusal]): playback stops and the page is told why. */
    private fun refuse(why: String) {
        UsbDirect.refusal = null
        val seq = current()
        exo.pause()
        tell(JSONObject().put("e", "error").put("seq", seq).put("epoch", epoch).put("msg", "direct:$why"))
    }

    /** The setting "drive the USB device directly" changed while a song is on Hi-Fi: the change made now (5.0.3, the
     *  listener: at once, a short break in the song rather than from the next one). */
    private fun setDirect(on: Boolean) {
        val to = UsbOutput.device ?: return
        quietly {
            if (on) {
                if (UsbDirect.holds(to)) return@quietly
                UsbDirect.hold(to) { why ->
                    if (UsbOutput.device?.id != to.id) return@hold
                    if (why == null) reroute(to) else refuse(why)
                }
            } else if (UsbDirect.holds(to)) {
                UsbDirect.release()
                reroute(to)
            }
        }
    }

    /** The system's driver taken from or given back to a DAC looks to it like the device unplugged: the player does
     *  not pause for that ("becoming noisy") while it happens. */
    private fun quietly(f: () -> Unit) {
        exo.setHandleAudioBecomingNoisy(false)
        main.removeCallbacks(noisyBack)
        f()
        main.postDelayed(noisyBack, NOISY_HOLD_MS)
    }

    private val noisyBack = Runnable { exo.setHandleAudioBecomingNoisy(true) }

    /** A song in place of whatever was there, at `at` seconds, paused; `ready` follows once it can play. */
    private fun load(o: JSONObject, seq: Int) {
        // (the song before is replaced, not stopped first: the player never stands empty between two songs, so the
        // system's controls stay up and steady through a change of song — 5.0.3, audit D09: they vanished and came back,
        // and a phone could refuse the service its foreground again in between)
        main.removeCallbacks(clearLater)
        songs.clear()
        told.clear()
        levelDb = SILENT_DB
        // (no USB output to be had: the load ends with that error — the page decides what plays instead, nothing is
        // prepared here meanwhile; audit D13)
        if (!useHifi(if (o.has("hifi") && !o.isNull("hifi")) o.getString("hifi") else null, o.optBoolean("direct"), seq)) {
            clear()
            return
        }
        songs[seq] = Song(seq, o.optDouble("balance", 1.0).toFloat(), o.optDouble("fade", 0.0))
        exo.playWhenReady = false
        exo.setMediaItem(item(o, seq), (o.optDouble("at", 0.0) * 1000).toLong())
        exo.prepare()
        applyVolume()
        startService()
    }

    /** The next song after `after` (the one loaded): it plays on from that one's last sample. */
    private fun queue(o: JSONObject, seq: Int) {
        val after = o.optInt("after", -1)
        val at = indexOf(after)
        if (at < 0) return tell(JSONObject().put("e", "error").put("seq", seq).put("msg", "nothing to follow"))
        while (exo.mediaItemCount > at + 1) dropAt(exo.mediaItemCount - 1)
        songs[seq] = Song(seq, o.optDouble("balance", 1.0).toFloat(), o.optDouble("fade", 0.0))
        exo.addMediaItem(item(o, seq))
    }

    private fun play(o: JSONObject, seq: Int) {
        if (seq != current()) return
        epoch = o.optInt("epoch", epoch)
        val took = tookPlayAt
        tookPlayAt = null
        val at = if (o.has("at")) o.getDouble("at") else null
        val stale = at != null && took != null && exo.isPlaying && abs(at - took) <= SEEK_SLACK_S
        // (a place the song already stands at is not sought again: the player would empty its buffer for nothing — the
        // page following a seek the media controls made, 5.0.3)
        val there = at != null && abs(exo.currentPosition / 1000.0 - at) <= RESUME_SLACK_S
        if (at != null && !stale && !there) exo.seekTo((at * 1000).toLong())
        exo.play()
        report()
    }

    /** The song held stopped: silent at once, and let go a moment later unless another song is loaded first (a change
     *  of song is a stop and a load: the controls are not taken down in between). */
    private fun stop(seq: Int) {
        val at = indexOf(seq)
        if (at < 0) return
        if (at != exo.currentMediaItemIndex) return dropAt(at)
        exo.pause()
        main.removeCallbacks(clearLater)
        main.postDelayed(clearLater, CLEAR_AFTER_MS)
    }

    private val clearLater = Runnable {
        clear()
        // (nothing plays here now: a DAC the app holds goes back to the system — the page may play through it next, as
        // the space does without headphones)
        UsbDirect.releaseSoon()
    }

    private fun clear() {
        exo.stop()
        exo.clearMediaItems()
        songs.clear()
        told.clear()
        levelDb = SILENT_DB
    }

    private fun dropAt(index: Int) {
        exo.getMediaItemAt(index).mediaId.toIntOrNull()?.let { songs.remove(it); told.remove(it) }
        exo.removeMediaItem(index)
    }

    private fun item(o: JSONObject, seq: Int): MediaItem {
        val meta = o.optJSONObject("meta") ?: JSONObject()
        return MediaItem.Builder()
            .setMediaId(seq.toString())
            .setUri(local(o.getString("url")))
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(meta.optString("title").ifEmpty { null })
                    .setArtist(meta.optString("artist").ifEmpty { null })
                    .setAlbumTitle(meta.optString("album").ifEmpty { null })
                    .setArtworkUri(meta.optString("cover").ifEmpty { null }?.let(::local))
                    .build(),
            )
            .build()
    }

    /** The page's address of a library file (<origin>/cadenza/…) as the host's media server serves it. */
    fun local(url: String): Uri {
        val rest = Uri.parse(url).let { (it.encodedPath ?: "").removePrefix(MediaProxy.PREFIX) + (it.encodedQuery?.let { q -> "?$q" } ?: "") }
        val port = NodeHost.mediaPort
        check(port != 0) { "the library is not up yet" }
        return Uri.parse("http://127.0.0.1:$port/$rest")
    }

    private fun current(): Int = exo.currentMediaItem?.mediaId?.toIntOrNull() ?: -1

    private fun indexOf(seq: Int): Int {
        for (i in 0 until exo.mediaItemCount) if (exo.getMediaItemAt(i).mediaId == seq.toString()) return i
        return -1
    }

    /** The page's volume, the song's balance, and its fade near its end. Media3's volume reaches 1 at most: what the
     *  balance raises above it goes to [setBoost], a gain on the player's audio session after the mix, so it changes
     *  with the song heard, not the one decoded ahead (docs/records/ANDROID-PLAN.md). True while the fade is near or
     *  under way, so the volume is set again often enough to fade smoothly. */
    private fun applyVolume(): Boolean {
        val song = songs[current()]
        var v = volume * (song?.balance ?: 1f)
        val dur = exo.duration
        var fading = false
        if (song != null && song.fade > 0 && dur != C.TIME_UNSET) {
            val left = (dur - exo.currentPosition) / 1000.0
            if (left < song.fade) v *= (left / song.fade).coerceIn(0.0, 1.0).toFloat()
            fading = left < song.fade + REPORT_HIDDEN_MS / 1000.0
        }
        exo.volume = v.coerceIn(0f, 1f)
        setBoost(if (UsbOutput.device == null) v else 1f)
        return fading
    }

    /** A gain above unity (the page's balance stays within the song's peak headroom, at most +12 dB: no limiting
     *  needed). Not on the Hi-Fi output, where the page sends no balance and the samples go untouched. */
    private fun setBoost(gain: Float) {
        val mb = if (gain > 1f) (2000 * log10(gain.toDouble())).roundToInt().coerceAtMost(MAX_BOOST_MB) else 0
        val session = exo.audioSessionId
        if (mb == boostMb && session == boostSession) return
        if (session != boostSession) {
            boost?.release()
            boost = null
            boostSession = session
        }
        boostMb = mb
        if (mb == 0) {
            boost?.enabled = false
            return
        }
        if (boost == null && session != C.AUDIO_SESSION_ID_UNSET)
            boost = runCatching { LoudnessEnhancer(session) }.onFailure { Log.w(TAG, "no gain effect", it) }.getOrNull()
        boost?.let {
            runCatching {
                it.setTargetGain(mb)
                it.enabled = true
            }
        }
    }

    /* ---------- what the page is told ---------- */

    private fun tell(o: JSONObject) {
        val to = page ?: return
        runCatching { to.postMessage(o.toString()) }
    }

    /** A command from the system's media controls (notification, lock screen, headphones). Play, pause and a place in
     *  the song are the player's own: done here at once, so the controls show what happened whatever the page is
     *  doing, and the page told to follow (5.0.3, audit D09: with the page frozen out of sight they waited on it, and
     *  the notification's bar sprang back). Next and previous are the page's queue's: asked of the page, and if it has
     *  not moved within a moment — frozen, or gone — the player moves on to the song it already holds next, or to the
     *  start of this one. */
    fun control(op: String, at: Double? = null) {
        if (!::exo.isInitialized) return ask(op, at)
        val was = current()
        when (op) {
            "play" -> {
                tookPlayAt = exo.currentPosition / 1000.0
                exo.play()
            }
            "pause" -> exo.pause()
            "seek" -> if (at != null) {
                exo.seekTo((at * 1000).toLong())
                tookPlayAt = at
            }
        }
        if (op == "play" || op == "pause" || op == "seek") report()
        ask(op, at)
        if (op == "next" || op == "prev") main.postDelayed({ unanswered(op, was) }, PAGE_GRACE_MS)
    }

    /** where the song stood when the player took up a play or a place itself (s; null: it has not): the page, following
     *  late, sends the place it last saw — the song set back by as long as it was frozen. That one place is not taken. */
    private var tookPlayAt: Double? = null

    /** The page did not move to another song for a next or previous from the controls (`was`: the song then). */
    private fun unanswered(op: String, was: Int) {
        if (!::exo.isInitialized || current() != was || was < 0) return
        Log.w(TAG, "the page did not carry out '$op' from the media controls: done by the player")
        if (op == "next" && exo.hasNextMediaItem()) {
            exo.seekToNextMediaItem()
            exo.play()
        } else if (op == "prev") exo.seekTo(0)
        report()
    }

    /** A command for the page to carry out (the player's own changes it follows: focus, headphones). */
    fun ask(op: String, at: Double? = null) {
        val o = JSONObject().put("e", "cmd").put("op", op)
        if (at != null) o.put("at", at)
        tell(o)
    }

    private val reporter = Runnable { report() }

    /** Where the song is, now; again shortly while it plays or waits to. */
    private fun report() {
        main.removeCallbacks(reporter)
        if (!::exo.isInitialized) return
        val seq = current()
        if (seq < 0) return
        val fading = applyVolume()
        val dur = exo.duration
        val t = steady(exo.currentPosition) / 1000.0
        tell(
            JSONObject()
                .put("e", "pos")
                .put("seq", seq)
                .put("epoch", epoch)
                .put("t", t)
                .put("run", exo.isPlaying)
                .put("limit", if (dur == C.TIME_UNSET) Double.MAX_VALUE else maxOf(t, dur / 1000.0))
                .put("db", if (exo.isPlaying) levelDb else SILENT_DB),
        )
        if (exo.playWhenReady) main.postDelayed(reporter, if (visible || fading) REPORT_MS else REPORT_HIDDEN_MS)
    }

    /** Media3's position, carried on by the clock where it stands still while the song plays and the sink goes on taking
     *  its audio: on a phone (2026-12-07, a listener's friend's) the position stopped renewing in the middle of a song
     *  while it played on — the page's clock, the lyrics and the picture all stood still until a pause and a play. It
     *  is carried no further than the audio the sink has taken since: a player that really stalls stands still. */
    private fun steady(raw: Long): Long {
        val now = SystemClock.elapsedRealtime()
        val written = writtenUs.get()
        if (!exo.isPlaying || raw != stillRaw) {
            // (only a position that has gone forward in this run, then stands still, is carried on: at a start or a
            // seek the output's own wait before the first sound is not one — carried, the lyrics ran ahead of it)
            moved = exo.isPlaying && stillRaw >= 0 && raw > stillRaw && (moved || raw - stillRaw < STUCK_MS * 4)
            stillRaw = raw
            stillAt = now
            stillWritten = written
            return raw
        }
        val still = now - stillAt
        if (still < STUCK_MS || !moved) return raw
        if (!warnedStill) {
            warnedStill = true
            Log.w(TAG, "the player's position stood still at $raw ms while it played: carried on by the clock")
        }
        val t = raw + minOf(still, (written - stillWritten) / 1000)
        val dur = exo.duration
        return if (dur != C.TIME_UNSET) minOf(t, dur) else t
    }

    private val events = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            val seq = current()
            if (state == Player.STATE_READY && seq >= 0 && told.add(seq))
                tell(JSONObject().put("e", "ready").put("seq", seq).put("dur", durationOrZero()))
            // (each end and error carries the run it came from, read as it happens: one the page has since replaced —
            // a seek, a play again — is not taken for the new run's; audit D04)
            if (state == Player.STATE_ENDED && seq >= 0) tell(JSONObject().put("e", "ended").put("seq", seq).put("epoch", epoch))
            report()
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) = report()

        override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
            if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) return
            val seq = item?.mediaId?.toIntOrNull() ?: return
            val index = exo.currentMediaItemIndex
            val before = if (index > 0) exo.getMediaItemAt(index - 1).mediaId.toIntOrNull() else null
            // (the next song is told it has begun before the one before is told it ended: the page takes the next one
            // over as it plays, and it must know that by then)
            told.add(seq)
            tell(JSONObject().put("e", "joined").put("seq", seq).put("dur", durationOrZero()))
            if (before != null) tell(JSONObject().put("e", "ended").put("seq", before).put("epoch", epoch))
            while (exo.currentMediaItemIndex > 0) dropAt(0)
            report()
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.w(TAG, "playback failed", error)
            // (a song the app's own driver would not take as it is: said so, not as a broken file)
            val refused = UsbDirect.refusal?.also { UsbDirect.refusal = null }
            val msg = if (refused != null) "direct:$refused" else error.errorCodeName
            tell(JSONObject().put("e", "error").put("seq", current()).put("epoch", epoch).put("msg", msg))
        }

        // Media3 paused or resumed by itself — audio focus lost or back, headphones unplugged: the page follows, so
        // its own state says the same (a pause the page asked for is not passed back)
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS ||
                reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY
            ) ask(if (playWhenReady) "play" else "pause")
            report()
        }
    }

    private fun durationOrZero() = exo.duration.let { if (it == C.TIME_UNSET) 0.0 else it / 1000.0 }

    /** The service that keeps playing with the app out of sight and shows the controls (once, while the app is in front:
     *  a service cannot be started from the background). */
    private fun startService() {
        // (the controls it shows are a notification: on many phones they are hidden until the app may post one)
        MainActivity.askNotificationsOnce()
        if (serviceStarted) return
        serviceStarted = runCatching { app.startService(Intent(app, PlaybackService::class.java)) }
            .onFailure { Log.w(TAG, "the playback service did not start", it) }
            .isSuccess
    }

    /** What a song's stream got on the Hi-Fi output, for the page (its badge): told once the stream is opened. */
    private fun tellFormat(seq: Int) {
        val a = UsbOutput.applied
        val o = JSONObject().put("e", "format").put("seq", seq).put("name", UsbOutput.device?.productName?.toString() ?: "")
        if (a != null) o.put("out", UsbOutput.formatJson(a)).put("exact", a.bitPerfect)
        tell(o)
    }

    /** The player's sink with two things before it: the level of what plays, for the picture (Media3's float output
     *  passes no audio processor, so it is read here), and, on the Hi-Fi output, the mixer set for each stream before
     *  the stream is opened ([UsbOutput.prepareFor]). Called on the playback thread. */
    private class Sink(sink: AudioSink) : ForwardingAudioSink(sink) {
        private var encoding = C.ENCODING_PCM_16BIT
        /** bytes in one frame of the stream, and its frames a second (0: not PCM, not counted) */
        private var frameBytes = 0
        private var rate = 0
        private var last: ByteBuffer? = null
        private var lastAt = -1

        override fun configure(config: AudioSink.AudioSinkConfig) {
            encoding = config.format.pcmEncoding
            frameBytes = runCatching { Util.getPcmFrameSize(encoding, config.format.channelCount) }.getOrDefault(0)
            rate = config.format.sampleRate.coerceAtLeast(0)
            if (UsbDirect.holds(UsbOutput.device)) {
                UsbOutput.setDirect(UsbDirect.appliedFor(rate, encoding))
                val seq = seqOf(config)
                if (seq != null) main.post { tellFormat(seq) }
            } else if (UsbOutput.device != null) {
                UsbOutput.prepareFor(config.format)
                val seq = seqOf(config)
                if (seq != null) main.post { tellFormat(seq) }
            }
            super.configure(config)
        }

        override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
            // (a buffer the sink did not take whole is handed again: measured once)
            if (buffer !== last || buffer.position() != lastAt) {
                last = buffer
                lastAt = buffer.position()
                measure(buffer, encoding)
            }
            val before = buffer.remaining()
            val taken = super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
            val used = before - buffer.remaining()
            if (used > 0 && frameBytes > 0 && rate > 0) writtenUs.addAndGet(used.toLong() / frameBytes * 1_000_000L / rate)
            return taken
        }

        /** The page's number of the song a stream is for, from the period it was opened for. */
        private fun seqOf(config: AudioSink.AudioSinkConfig): Int? = runCatching {
            val id = config.mediaPeriodId ?: return null
            val period = config.timeline.getPeriodByUid(id.periodUid, Timeline.Period())
            config.timeline.getWindow(period.windowIndex, Timeline.Window()).mediaItem.mediaId.toInt()
        }.getOrNull()
    }

    /** The level of what plays (dB of its mean square, the page's meter's measure), for the picture. */
    private fun measure(buffer: ByteBuffer, encoding: Int) {
        val b = buffer.duplicate().order(ByteOrder.nativeOrder())
        var sum = 0.0
        var n = 0
        when (encoding) {
            C.ENCODING_PCM_16BIT -> while (b.remaining() >= 2) {
                val v = b.short / 32768.0
                sum += v * v
                n++
            }
            C.ENCODING_PCM_24BIT -> while (b.remaining() >= 3) {
                val v = ((b.get().toInt() and 0xff) or ((b.get().toInt() and 0xff) shl 8) or (b.get().toInt() shl 16)) / 8388608.0
                sum += v * v
                n++
            }
            C.ENCODING_PCM_32BIT -> while (b.remaining() >= 4) {
                val v = b.int / 2147483648.0
                sum += v * v
                n++
            }
            C.ENCODING_PCM_FLOAT -> while (b.remaining() >= 4) {
                val v = b.float.toDouble()
                sum += v * v
                n++
            }
            else -> return
        }
        if (n > 0) levelDb = 10 * log10(1e-12 + sum / n)
    }
}
