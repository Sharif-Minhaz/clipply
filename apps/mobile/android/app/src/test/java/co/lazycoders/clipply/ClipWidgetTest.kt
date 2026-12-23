package co.lazycoders.clipply

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ClipWidgetTest {
    @Test
    fun findsTheTappedClipByItsId() {
        val items = listOf(
            JSONObject().put("label", "Latest"),
            JSONObject().put("id", "a").put("label", "Wifi").put("text", "hunter2"),
        )
        assertEquals("hunter2", ClipWidget.textOf(items, "a"))
        // Tapped on a row that was replaced meanwhile, or on nothing known: copy nothing, never a neighbour.
        assertNull(ClipWidget.textOf(items, "gone"))
        assertNull(ClipWidget.textOf(items, ""))
    }
}
