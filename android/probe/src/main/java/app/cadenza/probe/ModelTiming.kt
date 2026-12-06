package app.cadenza.probe

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.FloatBuffer
import kotlin.random.Random

/**
 * The rhythm networks on the phone (ANDROID-PLAN.md section 4, item 6): Beat This! and HTDemucs, the desktop's own ONNX
 * files (electron/native-models.json), run by ONNX Runtime with inputs of the shapes electron/infer.cjs gives them —
 * one 1500-frame mel window, one 7.8 s stereo segment. Each on the CPU, with XNNPACK and with NNAPI; per run times,
 * scaled to a four-minute song (9 windows, 41 segments: src/rhythm/neural/grid.ts and drums.ts strides), with the
 * phone's temperature before and after.
 */
object ModelTiming {
    private const val MEL_FRAMES = 1500
    private const val MEL_BINS = 128
    private const val SEGMENT = 343_980
    /** a four-minute song: Beat This! windows of 1500 frames at 50 a second, 1488 apart; HTDemucs segments a quarter
     *  overlapped */
    private const val SONG_WINDOWS = 9
    private const val SONG_SEGMENTS = 41
    private const val RUNS = 3
    private const val THREADS = 4

    fun measure(context: Context, progress: (JSONObject) -> Unit): JSONObject {
        val env = OrtEnvironment.getEnvironment()
        val out = JSONObject().put("ortVersion", env.version).put("before", thermal(context))
        val nets = JSONObject()
        out.put("nets", nets)
        for ((name, input, shape, perSong) in listOf(
            Net("beat_this", "spect", longArrayOf(1, MEL_FRAMES.toLong(), MEL_BINS.toLong()), SONG_WINDOWS),
            Net("htdemucs", "mix", longArrayOf(1, 2, SEGMENT.toLong()), SONG_SEGMENTS),
        )) {
            val file = unpack(context, "$name.onnx")
            val data = FloatArray(shape.fold(1L) { a, b -> a * b }.toInt()) { Random.nextFloat() * 0.2f - 0.1f }
            val results = JSONObject()
            nets.put(name, results)
            for (provider in listOf("cpu", "xnnpack", "nnapi")) {
                results.put(provider, runOne(env, file, provider, input, shape, data, perSong))
                progress(out)
            }
        }
        return out.put("after", thermal(context))
    }

    private data class Net(val name: String, val input: String, val shape: LongArray, val perSong: Int)

    private fun runOne(
        env: OrtEnvironment, file: File, provider: String, input: String, shape: LongArray, data: FloatArray, perSong: Int,
    ): JSONObject {
        val o = JSONObject()
        try {
            val opts = OrtSession.SessionOptions().apply {
                setIntraOpNumThreads(THREADS)
                when (provider) {
                    "xnnpack" -> addXnnpack(mapOf("intra_op_num_threads" to THREADS.toString()))
                    "nnapi" -> addNnapi()
                }
            }
            val t0 = System.nanoTime()
            env.createSession(file.absolutePath, opts).use { session ->
                o.put("openMs", ms(t0))
                val times = JSONArray()
                repeat(RUNS + 1) { i ->
                    OnnxTensor.createTensor(env, FloatBuffer.wrap(data), shape).use { tensor ->
                        val t = System.nanoTime()
                        session.run(mapOf(input to tensor)).use { }
                        // (the first run warms the session up: kept apart)
                        if (i == 0) o.put("firstRunMs", ms(t)) else times.put(ms(t))
                    }
                }
                val median = (0 until times.length()).map { times.getDouble(it) }.sorted()[times.length() / 2]
                o.put("runsMs", times).put("medianMs", median).put("songSeconds", median * perSong / 1000)
            }
        } catch (e: Throwable) {
            o.put("error", e.toString().take(300))
        }
        return o
    }

    /** The network's file, copied out of the APK once (ONNX Runtime opens it from a path). */
    private fun unpack(context: Context, name: String): File {
        val f = File(context.filesDir, "models/$name")
        val size = context.assets.openFd("models/$name").use { it.length }
        if (f.length() != size) {
            f.parentFile!!.mkdirs()
            context.assets.open("models/$name").use { i -> f.outputStream().use { i.copyTo(it, 1 shl 20) } }
        }
        return f
    }

    private fun thermal(context: Context): JSONObject {
        val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        return JSONObject()
            .put("thermalStatus", context.getSystemService(PowerManager::class.java).currentThermalStatus)
            .put("batteryTempC", (battery?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0)
            .put("batteryLevel", battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1)
    }

    private fun ms(from: Long) = (System.nanoTime() - from) / 1e6
}
