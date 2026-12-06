package app.cadenza.probe

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * Node from nodejs-mobile, started once in the process (it cannot start twice) on a thread of its own with a large
 * stack, running assets/node/scan.js. The script walks the given folders as plain files — the question is whether Node's
 * fs reads shared storage with only the media permission (ANDROID-PLAN.md section 4, items 4 and 5) — and writes what
 * it found to a JSON file, read back here when Node exits.
 */
object NodeRunner {
    init {
        System.loadLibrary("node")
        System.loadLibrary("noderunner")
    }

    @JvmStatic
    private external fun start(args: Array<String>): Int

    private var started = false

    /** (Node's own stack wants more than a Java thread's default) */
    private const val NODE_STACK_BYTES = 8L * 1024 * 1024

    /** Runs the scan of `roots`; `done` gets the script's findings (or why there are none). Once per process. */
    @Synchronized
    fun scan(context: Context, roots: List<String>, done: (JSONObject) -> Unit) {
        if (started) {
            done(JSONObject().put("error", "Node runs once per process: restart the probe to scan again"))
            return
        }
        started = true
        val dir = File(context.filesDir, "node").apply { mkdirs() }
        val script = File(dir, "scan.js")
        context.assets.open("node/scan.js").use { input -> script.outputStream().use { input.copyTo(it) } }
        val out = File(dir, "scan-result.json").apply { delete() }
        val run = Runnable {
            val t0 = System.nanoTime()
            val code = try {
                start(arrayOf("node", script.absolutePath, out.absolutePath) + roots)
            } catch (e: Throwable) {
                done(JSONObject().put("error", e.toString()))
                return@Runnable
            }
            val ms = (System.nanoTime() - t0) / 1e6
            val result = if (out.exists()) JSONObject(out.readText()) else JSONObject().put("error", "no result")
            done(result.put("exitCode", code).put("wallMsFromJava", ms))
        }
        Thread(null, run, "node", NODE_STACK_BYTES).start()
    }
}
