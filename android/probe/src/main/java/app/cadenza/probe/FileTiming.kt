package app.cadenza.probe

import android.content.Context
import android.provider.MediaStore
import org.json.JSONObject
import java.io.File

/**
 * The same walk and reads as Node's scan (assets/node/scan.js), done from Java, and the system's media index asked for
 * the same songs: whether opening files in shared storage is slow for everyone or only for Node, and how fast the
 * index answers what the walk finds (ANDROID-PLAN.md section 4, items 4 and 5).
 */
object FileTiming {
    private val AUDIO = setOf("flac", "mp3", "m4a", "mp4", "aac", "ogg", "opus", "wav", "ape", "wv", "aiff", "alac")
    private const val HEAD = 256 * 1024
    private const val READ_MOST = 2000

    fun measure(context: Context, roots: List<String>): JSONObject {
        val t0 = System.nanoTime()
        val songs = roots.flatMap { root ->
            File(root).walkTopDown().onEnter { !it.name.startsWith(".") }
                .filter { it.isFile && it.extension.lowercase() in AUDIO }.toList()
        }
        val walkMs = (System.nanoTime() - t0) / 1e6
        val buf = ByteArray(HEAD)
        var opened = 0
        val t1 = System.nanoTime()
        for (f in songs.take(READ_MOST)) {
            runCatching { f.inputStream().use { it.read(buf) } }.onSuccess { opened++ }
        }
        val readMs = (System.nanoTime() - t1) / 1e6
        // the index: every song's path, title, artist, album and length, as one query
        val t2 = System.nanoTime()
        var indexed = 0
        context.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            arrayOf(
                MediaStore.Audio.Media.DATA,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.DURATION,
            ),
            null, null, null,
        )?.use { c -> while (c.moveToNext()) { c.getString(0); c.getString(1); indexed++ } }
        val indexMs = (System.nanoTime() - t2) / 1e6
        return JSONObject()
            .put("songs", songs.size)
            .put("walkMs", walkMs)
            .put("read", opened)
            .put("readMs", readMs)
            .put("perSongMs", if (opened > 0) readMs / opened else JSONObject.NULL)
            .put("mediaStoreRows", indexed)
            .put("mediaStoreMs", indexMs)
    }
}
