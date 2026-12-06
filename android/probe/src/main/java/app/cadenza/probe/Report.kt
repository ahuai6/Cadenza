package app.cadenza.probe

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * The probe's findings, one section per question (ANDROID-PLAN.md section 4). Each section is written as it comes in:
 * to logcat (tag CadenzaProbe) and to report.json under the app's external files directory, which `adb pull` reads
 * without root (/sdcard/Android/data/app.cadenza.probe/files/report.json).
 */
class Report(context: Context) {
    private val file = File(context.getExternalFilesDir(null) ?: context.filesDir, "report.json")
    private val root = JSONObject()

    @Synchronized
    fun put(section: String, value: Any) {
        root.put(section, value)
        Log.i(TAG, "$section: $value")
        file.writeText(root.toString(2))
    }

    @Synchronized
    fun json(): String = root.toString(2)

    val path: String get() = file.absolutePath

    companion object {
        const val TAG = "CadenzaProbe"
    }
}
