package co.lazycoders.clipply

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

/**
 * Home screen widget: the latest text clips and the snippets, a tap copies one. Only the running app can decrypt the
 * history, so it leaves a small copy here (SecureStore) whenever something changes, and only while a widget is placed
 * and the app lock is off.
 */
class ClipWidget : AppWidgetProvider() {
    companion object {
        private const val STORE = "widget"
        private const val COPY = "co.lazycoders.clipply.WIDGET_COPY"
        private const val ID = "id"

        private fun ids(ctx: Context) = AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, ClipWidget::class.java))

        fun wanted(ctx: Context): Boolean = !AppLock.isOn(ctx) && ids(ctx).isNotEmpty()

        /** `[{id, label, text}]`, with `{label}` alone for a heading. */
        fun set(ctx: Context, items: JSONArray) {
            if (!wanted(ctx)) return
            SecureStore.put(ctx, STORE, items.toString())
            refresh(ctx)
        }

        fun clear(ctx: Context) {
            SecureStore.remove(ctx, STORE)
            refresh(ctx)
        }

        /** Null: the app has not filled it yet. */
        fun items(ctx: Context): List<JSONObject>? {
            if (AppLock.isOn(ctx)) return null
            val items = runCatching { SecureStore.get(ctx, STORE)?.let(::JSONArray) }.getOrNull() ?: return null
            return List(items.length()) { items.getJSONObject(it) }
        }

        fun textOf(items: List<JSONObject>, id: String): String? =
            items.firstOrNull { it.optString("id") == id }?.optString("text")?.ifEmpty { null }

        fun refresh(ctx: Context) {
            val ids = ids(ctx)
            if (ids.isEmpty()) return
            val manager = AppWidgetManager.getInstance(ctx)
            manager.updateAppWidget(ids, views(ctx))
            @Suppress("DEPRECATION") // Its replacement needs Android 12.
            manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
        }

        private fun views(ctx: Context) = RemoteViews(ctx.packageName, R.layout.widget).apply {
            val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val openApp = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE)
            setOnClickPendingIntent(R.id.widget_title, openApp)
            setOnClickPendingIntent(R.id.widget_empty, openApp)
            @Suppress("DEPRECATION") // Its replacement needs Android 12.
            setRemoteAdapter(R.id.widget_list, Intent(ctx, ClipWidgetService::class.java))
            setEmptyView(R.id.widget_list, R.id.widget_empty)
            setTextViewText(
                R.id.widget_empty,
                ctx.getString(if (AppLock.isOn(ctx)) R.string.widget_locked else if (items(ctx) == null) R.string.widget_unfilled else R.string.widget_none),
            )
            // Each row adds its clip's id, so this one has to be mutable; it names its receiver, which is not exported.
            val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            val copy = Intent(ctx, ClipWidget::class.java).setAction(COPY)
            setPendingIntentTemplate(R.id.widget_list, PendingIntent.getBroadcast(ctx, 0, copy, mutable or PendingIntent.FLAG_UPDATE_CURRENT))
        }

        fun row(ctx: Context, item: JSONObject): RemoteViews {
            if (!item.has("id")) return RemoteViews(ctx.packageName, R.layout.widget_heading).apply { setTextViewText(R.id.widget_heading, item.getString("label")) }
            return RemoteViews(ctx.packageName, R.layout.widget_row).apply {
                setTextViewText(R.id.widget_row, item.getString("label"))
                setOnClickFillInIntent(R.id.widget_row, Intent().putExtra(ID, item.getString("id")))
            }
        }
    }

    override fun onUpdate(ctx: Context, manager: AppWidgetManager, ids: IntArray) {
        refresh(ctx)
        ClipplyNativePlugin.instance?.widgetPlaced()
    }

    /** The last one was removed from the home screen. */
    override fun onDisabled(ctx: Context) = SecureStore.remove(ctx, STORE)

    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != COPY) return super.onReceive(ctx, intent)
        val text = items(ctx)?.let { textOf(it, intent.getStringExtra(ID) ?: "") } ?: return
        try {
            ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Clipply", text))
            // Android 13 and later show what was copied themselves.
            if (Build.VERSION.SDK_INT < 33) Toast.makeText(ctx, R.string.widget_copied, Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            LogFile.warn(ctx, "widget copy failed: ${e.javaClass.simpleName}")
        }
    }
}

class ClipWidgetService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = object : RemoteViewsFactory {
        private var items = emptyList<JSONObject>()

        override fun onCreate() = Unit
        override fun onDestroy() = Unit
        override fun onDataSetChanged() {
            items = ClipWidget.items(applicationContext) ?: emptyList()
        }
        override fun getCount() = items.size
        // Asked for a row that is gone when the list shrinks meanwhile.
        override fun getViewAt(position: Int): RemoteViews? = items.getOrNull(position)?.let { ClipWidget.row(applicationContext, it) }
        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount() = 2
        override fun getItemId(position: Int) = position.toLong()
        override fun hasStableIds() = false
    }
}
