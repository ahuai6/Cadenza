package app.cadenza

import android.content.Context
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.FilterInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * The library's files for the page, at <origin>/cadenza/<kind>/<rest> (the page builds them with hostUrl, src/app/
 * bridge.ts): the rhythm models straight from the APK; everything else — covers, audio, a song's MV — from the host's
 * media server (android/host/media-server.cjs), ranges and all, on the page's own origin so the audio graph and the
 * GPU's textures read them as same-origin.
 */
class MediaProxy(private val context: Context) {
    companion object {
        const val PREFIX = "/cadenza/"
        private const val CONNECT_MS = 5000
        private const val READ_MS = 60000
    }

    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        val path = request.url.encodedPath ?: return null
        if (!path.startsWith(PREFIX)) return null
        val rest = path.removePrefix(PREFIX)
        if (rest.startsWith("model/")) return model(rest.removePrefix("model/"))
        val port = NodeHost.awaitMedia()
        if (port == 0) return status(503, "Service Unavailable")
        val query = request.url.encodedQuery?.let { "?$it" } ?: ""
        val conn = URL("http://127.0.0.1:$port/$rest$query").openConnection() as HttpURLConnection
        conn.connectTimeout = CONNECT_MS
        conn.readTimeout = READ_MS
        conn.requestMethod = request.method
        conn.setRequestProperty("x-cadenza-token", NodeHost.token)
        request.requestHeaders["Range"]?.let { conn.setRequestProperty("Range", it) }
        request.requestHeaders["range"]?.let { conn.setRequestProperty("Range", it) }
        val code = conn.responseCode
        val headers = mutableMapOf<String, String>()
        // (the type goes as the response's own; given again among the headers, the page read it twice)
        for ((k, v) in conn.headerFields)
            if (k != null && v.isNotEmpty() && !k.equals("Content-Type", ignoreCase = true)) headers[k] = v.joinToString(", ")
        val type = (conn.contentType ?: "application/octet-stream").substringBefore(';').trim()
        val body: InputStream = (if (code >= 400) conn.errorStream else conn.inputStream) ?: InputStream.nullInputStream()
        // (the connection let go when the WebView closes the stream: a seek abandons the old range)
        // The WebView applies a request's range to an intercepted response itself: it takes the stream for the whole file
        // and skips to the range's first byte. The host has already answered with just the range, so the bytes before
        // it are skipped as if read, without reading anything (a range not from 0 failed, 2026-12-07: the skip ran past
        // the end of the part).
        val before = if (code == 206) rangeStart(conn.getHeaderField("Content-Range")) else 0L
        val stream = object : FilterInputStream(body) {
            private var unskipped = before

            override fun skip(n: Long): Long {
                val virtual = minOf(n, unskipped)
                unskipped -= virtual
                return virtual + if (n > virtual) super.skip(n - virtual) else 0L
            }

            override fun close() {
                super.close()
                conn.disconnect()
            }
        }
        return WebResourceResponse(type, null, code, reason(code), headers, stream)
    }

    /** One of the rhythm models for the page's WebGPU kernels (only the files the engine names). */
    private fun model(name: String): WebResourceResponse {
        if (name != "beat_this-wgsl.bin" && name != "htdemucs-wgsl.bin") return status(404, "Not Found")
        val stream = runCatching { context.assets.open("models/$name") }.getOrNull() ?: return status(404, "Not Found")
        return WebResourceResponse("application/octet-stream", null, 200, "OK", emptyMap(), stream)
    }

    /** The first byte of a "bytes first-last/size" range (0 when there is none). */
    private fun rangeStart(contentRange: String?): Long =
        contentRange?.let { Regex("""bytes (\d+)-""").find(it)?.groupValues?.get(1)?.toLongOrNull() } ?: 0L

    private fun status(code: Int, reason: String) =
        WebResourceResponse("text/plain", null, code, reason, emptyMap(), InputStream.nullInputStream())

    private fun reason(code: Int) = when (code) {
        200 -> "OK"
        206 -> "Partial Content"
        403 -> "Forbidden"
        404 -> "Not Found"
        409 -> "Conflict"
        416 -> "Range Not Satisfiable"
        else -> "Status $code"
    }
}
