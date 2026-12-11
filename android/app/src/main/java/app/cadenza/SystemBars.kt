package app.cadenza

import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.util.Log
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONObject

/**
 * The system's bars on the phone (docs/design/phone.md, 触控规则): the page draws under them, transparent. Their room
 * is given to the page (insets, CSS px): the status bar's above, which its title bar takes; the navigation bar's below
 * while upright, which its row of places takes. On its side the navigation bar and a cutout keep their room outside the
 * page (the screen's padding, in the page's own ground colour), so the player bar at the page's right edge stays clear
 * of the buttons. The room is the bars' as they are when shown, so hiding them moves nothing.
 *
 * The page says when to hide them (over the playing page, the effect lyrics and the space), whether its paper is light
 * (the bars' icons dark), and its ground; over the `cadenzaScreen` object (androidx.webkit addWebMessageListener, main
 * thread):
 *   page → app  {op:'hello'} · {op:'bars', shown, light, ground} · {op:'turn', to:'landscape'|'follow'}
 *   app → page  {e:'insets', t, b, kept}
 *
 * Some phones keep a strip of the screen out of the app's window while its bars are hidden, whatever the window asks
 * (a maker's own setting for the camera's cut-out, per app): hiding them there leaves a black band along the edge and
 * moves the whole page into the smaller window. Seen once — the window no longer at the screen's corner while the bars
 * are hidden —, the bars stay shown until the app is next started (`kept`, for this launch only: the setting is looked
 * at again at every start, so one changed in the phone's settings takes effect at once — 2026-12-11, the listener's
 * choice over once per version), and the page keeps their room where it would have used it.
 */
object SystemBars {
    private const val TAG = "CadenzaBars"
    private const val PREFS = "system-bars"
    private const val GROUND = "ground"
    private const val LIGHT = "light"

    private var activity: Activity? = null
    private var root: View? = null
    private var page: JavaScriptReplyProxy? = null
    /** the room given to the page (CSS px) */
    private var top = 0f
    private var bottom = 0f
    /** what the page asked for last, applied again to a new screen */
    private var shown = true
    private var light = true
    private var ground = Color.BLACK
    /** the bars stay shown: this phone keeps their strip out of the window while they are hidden (this launch) */
    private var kept = false
    private val corner = IntArray(2)

    /** A screen comes: the page draws under its bars from now on. */
    fun attach(screen: Activity, view: View) {
        activity = screen
        root = view
        val window = screen.window
        window.setDecorFitsSystemWindows(false)
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.TRANSPARENT
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.TRANSPARENT
        window.isNavigationBarContrastEnforced = false
        window.isStatusBarContrastEnforced = false
        val prefs = screen.getSharedPreferences(PREFS, Activity.MODE_PRIVATE)
        // (what earlier versions remembered per version of the app: no longer read)
        prefs.all.keys.filter { it.startsWith("kept-") }.takeIf { it.isNotEmpty() }?.let { old ->
            prefs.edit().apply { old.forEach(::remove) }.apply()
        }
        // (the page's ground and its bars' tone as it last had them, from the first frame: not a black screen while the
        // page starts — the page's own startup mask then shows the same ground, index.html)
        ground = prefs.getInt(GROUND, groundOf(screen))
        light = prefs.getBoolean(LIGHT, Color.luminance(ground) > 0.5f)
        view.setBackgroundColor(ground)
        view.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ -> checkKept(v) }
        view.setOnApplyWindowInsetsListener { v, insets ->
            // (the bars' room as when shown: hiding them over the playing page leaves the page where it is)
            val bars = insets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars())
            val cut = insets.getInsets(WindowInsets.Type.displayCutout())
            val upright = screen.resources.configuration.orientation != Configuration.ORIENTATION_LANDSCAPE
            val l = maxOf(bars.left, cut.left)
            val r = maxOf(bars.right, cut.right)
            // (the room the bars take inside this window: none where the window itself starts below them)
            v.getLocationOnScreen(corner)
            val t = maxOf(0, maxOf(bars.top, cut.top) - corner[1])
            val b = maxOf(bars.bottom, cut.bottom)
            v.setPadding(l, 0, r, if (upright) 0 else b)
            val density = screen.resources.displayMetrics.density
            setRoom(t / density, if (upright) b / density else 0f)
            WindowInsets.CONSUMED
        }
        apply()
    }

    /** The window laid out with the bars hidden: away from the screen's corner, this phone kept their strip from it. */
    private fun checkKept(v: View) {
        val screen = activity ?: return
        // (a window beside another one, split or floating, is away from the corner by its own nature)
        if (kept || shown || screen.isInMultiWindowMode) return
        v.getLocationOnScreen(corner)
        if (corner[0] <= 0 && corner[1] <= 0) return
        Log.i(TAG, "the window is kept from the screen's edge while the bars are hidden: they stay shown")
        kept = true
        apply()
        tellRoom()
    }

    fun detach(screen: Activity) {
        if (activity !== screen) return
        activity = null
        root = null
    }

    fun fromPage(data: String, reply: JavaScriptReplyProxy) {
        val o = runCatching { JSONObject(data) }.getOrNull() ?: return
        when (o.optString("op")) {
            "hello" -> {
                page = reply
                tellRoom()
            }
            "bars" -> {
                page = reply
                shown = o.optBoolean("shown", true)
                light = o.optBoolean("light", true)
                ground = color(o.optString("ground")) ?: ground
                activity?.getSharedPreferences(PREFS, Activity.MODE_PRIVATE)?.edit()
                    ?.putInt(GROUND, ground)?.putBoolean(LIGHT, light)?.apply()
                apply()
            }
            // (the page's own way onto its side, the system's rotation lock aside: on its side whichever way it is held,
            // or back to following the system — upright again while the lock is on)
            "turn" -> activity?.requestedOrientation =
                if (o.optString("to") == "landscape") ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            else -> Log.w(TAG, "unknown message: ${data.take(80)}")
        }
    }

    /** The ground the page has before it has said: the one it last had (kept), or the default theme's — dark
     *  (settings/schema.ts), the page's own --bg. */
    fun groundOf(context: android.content.Context): Int {
        val kept = context.getSharedPreferences(PREFS, Activity.MODE_PRIVATE)
        if (kept.contains(GROUND)) return kept.getInt(GROUND, Color.WHITE)
        return Color.rgb(14, 14, 14)
    }

    /** The page's colour as the browser resolves it: rgb(r, g, b) or rgba(r, g, b, a), the alpha left out. */
    private fun color(css: String): Int? {
        val n = Regex("""[\d.]+""").findAll(css).map { it.value.toFloat() }.toList()
        if (!css.trim().startsWith("rgb") || n.size < 3) return null
        return Color.rgb(n[0].toInt().coerceIn(0, 255), n[1].toInt().coerceIn(0, 255), n[2].toInt().coerceIn(0, 255))
    }

    private fun setRoom(t: Float, b: Float) {
        if (t == top && b == bottom) return
        top = t
        bottom = b
        tellRoom()
    }

    private fun tellRoom() {
        val to = page ?: return
        runCatching { to.postMessage(JSONObject().put("e", "insets").put("t", top.toDouble()).put("b", bottom.toDouble()).put("kept", kept).toString()) }
    }

    private fun apply() {
        val screen = activity ?: return
        root?.setBackgroundColor(ground)
        val c = screen.window.insetsController ?: return
        val icons = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        c.setSystemBarsAppearance(if (light) icons else 0, icons)
        // (hidden, a swipe from the edge shows them for a moment over the page)
        c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (shown || kept) c.show(WindowInsets.Type.systemBars()) else c.hide(WindowInsets.Type.systemBars())
    }
}
