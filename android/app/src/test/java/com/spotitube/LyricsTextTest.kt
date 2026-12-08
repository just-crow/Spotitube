package com.spotitube

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LyricsTextTest {
    @Test fun everyLabelIsUniqueAndStartsWithBlank() {
        assertEquals(28, LyricsText.LABELS.length)
        assertEquals('-', LyricsText.LABELS[0])
        assertEquals(LyricsText.LABELS.length, LyricsText.LABELS.toSet().size)
    }

    @Test fun romanizesLatinLettersNfdCannotReduce() {
        assertEquals("cafe", LyricsText.romanize("café"))
        assertEquals("lodz", LyricsText.romanize("łódź"))
        assertEquals("yildiz", LyricsText.romanize("yıldız"))
        assertEquals("sdjccz", LyricsText.romanize("ŠĐČĆŽ"))
        assertEquals("aeroskobing", LyricsText.romanize("Ærøskøbing"))
        assertEquals("strasse", LyricsText.romanize("Straße"))
    }

    @Test fun romanizesCyrillicWithUromanDigraphs() {
        assertEquals("privet", LyricsText.romanize("Привет"))
        assertEquals("shapka", LyricsText.romanize("шапка"))
        assertEquals("zhizn", LyricsText.romanize("жизнь"))
        assertEquals("chaj", LyricsText.romanize("чай"))
        assertEquals("tsar", LyricsText.romanize("царь"))
        assertEquals("yuzhnyj", LyricsText.romanize("южный"))
        assertEquals("yolka", LyricsText.romanize("Ёлка"))
    }

    @Test fun romanizesGreekHebrewAndArabicLyrics() {
        assertEquals("thalassa", LyricsText.romanize("θάλασσα"))
        assertEquals("psychi", LyricsText.romanize("ψυχή"))
        assertEquals("shlvm", LyricsText.romanize("שלום"))
        assertEquals("mrhba", LyricsText.romanize("مرحبا"))
        assertTrue(LyricsText.tokens("θάλασσα").isNotEmpty())
        assertTrue(LyricsText.tokens("שלום").isNotEmpty())
        assertTrue(LyricsText.tokens("مرحبا").isNotEmpty())
    }

    @Test fun defersCjkAndThaiLikeTheWhisperPath() {
        assertEquals("", LyricsText.romanize("寿司"))
        assertEquals("", LyricsText.romanize("สวัสดี"))
        assertTrue(LyricsText.tokens("寿司").isEmpty())
    }

    @Test fun unalignableWordsStayEmpty() {
        assertEquals("", LyricsText.romanize(""))
        assertEquals("", LyricsText.romanize("123"))
        assertEquals("", LyricsText.romanize("!!!"))
        assertTrue(LyricsText.tokens("123").isEmpty())
    }

    @Test fun segmentsWordsAndKeepsTheirCharacterOffsets() {
        val line = "We don't stop, šđčćž!"
        val words = LyricsText.words(line)
        assertEquals(listOf("We", "don't", "stop", "šđčćž"), words.map { it.text })
        for (word in words) {
            assertEquals(word.text, line.substring(word.index, word.index + word.text.length))
        }
    }

    @Test fun tokensOnlyReferenceRealLabelColumns() {
        for (word in listOf("hello", "Привет", "θάλασσα", "שלום", "مرحبا")) {
            for (token in LyricsText.tokens(word)) {
                assertTrue(token in 1 until LyricsText.LABELS.length)
            }
        }
    }
}
