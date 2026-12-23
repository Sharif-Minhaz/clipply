package co.lazycoders.clipply

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LogFileTest {
    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun keepsOneOlderFileAndReadsOldestFirst() {
        val dir = tmp.newFolder("logs")
        assertEquals("", String(LogFile.read(dir)))
        for (line in listOf("one", "two", "three", "four", "five")) LogFile.append(dir, line, maxBytes = 5)
        // Past 5 bytes the file moves aside, replacing the older one: "one two" is gone.
        assertEquals("three\nfour\nfive\n", String(LogFile.read(dir)))
    }
}
