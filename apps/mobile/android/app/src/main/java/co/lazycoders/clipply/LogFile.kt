package co.lazycoders.clipply

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * What went wrong on this phone, kept across restarts: the app's log records (redacted by packages/logger) and
 * the upload worker's, as JSON lines like the desktop's main.log. Never put clip content or keys in here.
 */
object LogFile {
    private const val MAX_BYTES = 1024 * 1024L

    fun dir(ctx: Context) = File(ctx.noBackupFilesDir, "logs")

    @Synchronized
    fun append(dir: File, line: String, maxBytes: Long = MAX_BYTES) {
        // Logging must never take the app down.
        runCatching {
            dir.mkdirs()
            val file = File(dir, "main.log")
            if (file.length() > maxBytes) file.renameTo(File(dir, "main.log.1"))
            file.appendText(line + "\n")
        }
    }

    /** Oldest first. */
    @Synchronized
    fun read(dir: File): ByteArray =
        listOf("main.log.1", "main.log").map { File(dir, it) }.filter { it.exists() }.fold(ByteArray(0)) { all, f -> all + f.readBytes() }

    fun warn(ctx: Context, message: String) {
        Log.w("Clipply", message)
        append(dir(ctx), JSONObject().put("level", "warn").put("scope", "worker").put("message", message.take(200)).put("time", System.currentTimeMillis()).toString())
    }
}
