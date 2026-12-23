package co.lazycoders.clipply

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * "Paste in order": puts several texts on the clipboard one at a time. Android tells nobody when something is
 * pasted, so a notification offers the next one; writing the clipboard is allowed from there (reading is not).
 * The waiting texts are stored encrypted, because Android may end the app while another one is in front.
 */
object PasteQueue {
    const val NEXT = "co.lazycoders.clipply.PASTE_NEXT"
    const val STOP = "co.lazycoders.clipply.PASTE_STOP"
    private const val STORE = "paste.queue"
    private const val CHANNEL = "paste"
    private const val NOTIFICATION = 41

    /** The text to put on the clipboard now, its place, and what is stored for the next step (null after the last). */
    data class Step(val text: String, val n: Int, val total: Int, val rest: JSONObject?)

    fun step(state: JSONObject): Step? {
        val texts = state.getJSONArray("texts")
        val at = state.getInt("at")
        if (at >= texts.length()) return null
        val rest = if (at + 1 < texts.length()) JSONObject().put("texts", texts).put("at", at + 1) else null
        return Step(texts.getString(at), at + 1, texts.length(), rest)
    }

    fun start(ctx: Context, texts: JSONArray) {
        SecureStore.put(ctx, STORE, JSONObject().put("texts", texts).put("at", 0).toString())
        next(ctx)
    }

    @Synchronized
    fun next(ctx: Context) {
        val step = SecureStore.get(ctx, STORE)?.let { step(JSONObject(it)) } ?: return stop(ctx)
        ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Clipply", step.text))
        if (step.rest != null) SecureStore.put(ctx, STORE, step.rest.toString()) else SecureStore.remove(ctx, STORE)
        show(ctx, step)
    }

    fun stop(ctx: Context) {
        SecureStore.remove(ctx, STORE)
        ctx.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
    }

    /** Without its notification (the phone restarted) a queue cannot go on: its texts are not kept. */
    fun forgetIfGone(ctx: Context) {
        val shown = ctx.getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == NOTIFICATION }
        if (!shown) SecureStore.remove(ctx, STORE)
    }

    /** Never shows the text itself: notifications are readable on the lock screen. */
    @SuppressLint("MissingPermission", "NotificationPermission") // The plugin asks before it starts a queue.
    private fun show(ctx: Context, step: Step) {
        val manager = ctx.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Paste in order", NotificationManager.IMPORTANCE_LOW))
        }
        val last = step.rest == null
        val builder = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_tile_clipboard)
            .setContentTitle("${step.n} of ${step.total} is ready to paste")
            .setContentText(if (last) "That is the last one." else "Paste it, then tap Next.")
            .setOnlyAlertOnce(true)
            .setDeleteIntent(intent(ctx, STOP))
        if (!last) builder.addAction(0, "Next", intent(ctx, NEXT)).addAction(0, "Stop", intent(ctx, STOP))
        manager.notify(NOTIFICATION, builder.build())
    }

    private fun intent(ctx: Context, action: String): PendingIntent = PendingIntent.getBroadcast(
        ctx, 0, Intent(ctx, PasteQueueReceiver::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
}

class PasteQueueReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        try {
            if (intent.action == PasteQueue.NEXT) PasteQueue.next(context) else PasteQueue.stop(context)
        } catch (e: Exception) {
            LogFile.warn(context, "paste queue failed: ${e.javaClass.simpleName}")
        }
    }
}
