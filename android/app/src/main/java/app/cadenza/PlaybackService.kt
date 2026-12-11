package app.cadenza

import android.app.PendingIntent
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Player
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Keeps the app playing out of sight and gives the system its media controls: the notification, the lock screen,
 * headphone and car buttons (Media3's session around [NativePlayer]'s player). The service goes to the foreground by
 * itself while a song plays and leaves it when playing stops.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        NativePlayer.ensure(this)
        // (the app's own letter in the status bar, not the library's play sign)
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this).build().apply { setSmallIcon(R.drawable.ic_notification) },
        )
        // (a tap on the controls brings the app back as it was)
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        session = MediaSession.Builder(this, PageCommands(NativePlayer.exo))
            .setSessionActivity(open)
            .setBitmapLoader(CoverLoader())
            .build()
            .also(::addSession)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    override fun onDestroy() {
        session?.release()
        session = null
        super.onDestroy()
    }
}

/**
 * The player as the system's controls see it, with what they ask passed to the page (the page's queue decides what
 * "next" is, and its state has to stay the one that is true): play, pause, next, previous, a place in the song. Next
 * and previous are always offered — the player holds one song or two, the page's queue has the rest.
 */
@OptIn(UnstableApi::class)
private class PageCommands(player: Player) : ForwardingSimpleBasePlayer(player) {
    override fun getState(): State {
        val state = super.getState()
        val commands = state.availableCommands.buildUpon()
            .addAll(
                Player.COMMAND_SEEK_TO_NEXT,
                Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_PREVIOUS,
                Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
            )
            .build()
        return state.buildUpon().setAvailableCommands(commands).build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
        NativePlayer.control(if (playWhenReady) "play" else "pause")
        return Futures.immediateVoidFuture()
    }

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
        when (seekCommand) {
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> NativePlayer.control("next")
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> NativePlayer.control("prev")
            else -> NativePlayer.control("seek", positionMs / 1000.0)
        }
        return Futures.immediateVoidFuture()
    }

    override fun handleStop(): ListenableFuture<*> {
        NativePlayer.control("pause")
        return Futures.immediateVoidFuture()
    }
}

/** Covers for the controls, from the host's media server (its addresses need the host's secret, as the songs do). */
@OptIn(UnstableApi::class)
private class CoverLoader : BitmapLoader {
    companion object {
        private const val CONNECT_MS = 5000
        private const val READ_MS = 10000
    }

    private val work = MoreExecutors.listeningDecorator(Executors.newSingleThreadExecutor())

    override fun supportsMimeType(mimeType: String) = mimeType.startsWith("image/")

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = work.submit<Bitmap> { decode(data) }

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> = work.submit<Bitmap> {
        val conn = URL(uri.toString()).openConnection() as HttpURLConnection
        conn.connectTimeout = CONNECT_MS
        conn.readTimeout = READ_MS
        conn.setRequestProperty("x-cadenza-token", NodeHost.token)
        try {
            check(conn.responseCode == 200) { "cover answered ${conn.responseCode}" }
            decode(conn.inputStream.use { it.readBytes() })
        } finally {
            conn.disconnect()
        }
    }

    private fun decode(data: ByteArray): Bitmap =
        checkNotNull(BitmapFactory.decodeByteArray(data, 0, data.size)) { "not a picture" }
}
