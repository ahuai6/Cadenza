package app.cadenza

import android.content.Context
import android.content.pm.ApplicationInfo

/** Facts about the build the app runs as. */
object BuildConfigFlags {
    /** a debug build: the page may be inspected from the development machine (chrome://inspect) */
    fun debuggable(context: Context) = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
}
