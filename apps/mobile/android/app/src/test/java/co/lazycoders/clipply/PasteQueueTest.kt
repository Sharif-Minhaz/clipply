package co.lazycoders.clipply

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PasteQueueTest {
    @Test
    fun givesEachTextOnceInOrder() {
        var state: JSONObject? = JSONObject().put("texts", JSONArray(listOf("a", "b", "c"))).put("at", 0)
        val seen = mutableListOf<String>()
        while (state != null) {
            // As between two taps: only the stored string is left.
            val step = PasteQueue.step(JSONObject(state.toString()))!!
            seen += "${step.text}${step.n}/${step.total}"
            state = step.rest
        }
        assertEquals(listOf("a1/3", "b2/3", "c3/3"), seen)
        assertNull(PasteQueue.step(JSONObject().put("texts", JSONArray()).put("at", 0)))
    }
}
