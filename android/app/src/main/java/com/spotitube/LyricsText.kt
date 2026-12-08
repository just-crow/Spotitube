package com.spotitube

import android.os.Build
import java.text.Normalizer
import java.util.Locale

/**
 * Word segmentation and romanization for forced alignment into the MMS_FA label set.
 * The acoustic model emits 29 columns: CTC blank, 27 uroman characters and a padding
 * column. Tokens must therefore be drawn from [LABELS].
 */
internal object LyricsText {
    const val LABELS = "-aienoutsrmkldghybpwcvjzf'qx"

    data class Word(val index: Int, val text: String)

    private val marks = Regex("\\p{M}+")
    private val wordPattern = Regex("[\\p{L}\\p{M}]+(?:['’][\\p{L}\\p{M}]+)*")
    private val deferredScript = Regex("[\\p{IsHan}\\p{IsHiragana}\\p{IsKatakana}\\p{IsHangul}\\p{IsThai}]")

    // Latin letters that survive NFD unchanged plus their closest uroman spelling.
    private val latinFixes = mapOf(
        'ł' to "l", 'ø' to "o", 'đ' to "dj", 'ð' to "d", 'þ' to "th", 'æ' to "ae",
        'œ' to "oe", 'ß' to "ss", 'ı' to "i", 'ħ' to "h", 'ŧ' to "t", 'ƞ' to "n",
        'ƙ' to "k", 'ƴ' to "y", 'ƈ' to "c", 'ƒ' to "f", 'ƶ' to "z",
    )

    // Cyrillic, Greek, Hebrew and Arabic use uroman-style digraphs so the romanized text
    // matches what the forced-alignment model was trained on. Empty values drop the
    // character (soft and hard signs, for example).
    private val tables: Map<Char, String> = buildMap {
        val roman = listOf(
            "a", "b", "v", "g", "d", "dj", "e", "zh", "z", "i", "j", "k", "l", "lj", "m",
            "n", "nj", "o", "p", "r", "s", "t", "c", "u", "f", "kh", "ts", "ch", "dz", "sh",
        )
        "абвгдђежзијклљмнњопрстћуфхцчџш".forEachIndexed { index, char -> put(char, roman[index]) }
        putAll(mapOf(
            'ђ' to "dj", 'ѓ' to "gj", 'ѕ' to "dz", 'ї' to "yi", 'ј' to "j", 'ќ' to "kj",
            'ў' to "u", 'џ' to "dz", 'щ' to "shch", 'ъ' to "", 'ы' to "y", 'ь' to "",
            'э' to "e", 'ю' to "yu", 'я' to "ya", 'ё' to "yo", 'і' to "i", 'й' to "j",
        ))
        putAll(mapOf(
            'α' to "a", 'β' to "v", 'γ' to "g", 'δ' to "d", 'ε' to "e", 'ζ' to "z",
            'η' to "i", 'θ' to "th", 'ι' to "i", 'κ' to "k", 'λ' to "l", 'μ' to "m",
            'ν' to "n", 'ξ' to "x", 'ο' to "o", 'π' to "p", 'ρ' to "r", 'σ' to "s",
            'ς' to "s", 'τ' to "t", 'υ' to "y", 'φ' to "f", 'χ' to "ch", 'ψ' to "ps",
            'ω' to "o",
        ))
        putAll(mapOf(
            'א' to "a", 'ב' to "b", 'ג' to "g", 'ד' to "d", 'ה' to "h", 'ו' to "v",
            'ז' to "z", 'ח' to "kh", 'ט' to "t", 'י' to "y", 'ך' to "kh", 'כ' to "k",
            'ל' to "l", 'ם' to "m", 'מ' to "m", 'ן' to "n", 'נ' to "n", 'ס' to "s",
            'ע' to "'", 'ף' to "f", 'פ' to "p", 'ץ' to "ts", 'צ' to "ts", 'ק' to "q",
            'ר' to "r", 'ש' to "sh", 'ת' to "t",
        ))
        putAll(mapOf(
            'ا' to "a", 'آ' to "a", 'أ' to "a", 'إ' to "a", 'ٱ' to "a", 'ب' to "b",
            'ت' to "t", 'ث' to "th", 'ج' to "j", 'ح' to "h", 'خ' to "kh", 'د' to "d",
            'ذ' to "dh", 'ر' to "r", 'ز' to "z", 'س' to "s", 'ش' to "sh", 'ص' to "s",
            'ض' to "d", 'ط' to "t", 'ظ' to "z", 'ع' to "'", 'غ' to "gh", 'ف' to "f",
            'ق' to "q", 'ك' to "k", 'ل' to "l", 'م' to "m", 'ن' to "n", 'ه' to "h",
            'و' to "w", 'ي' to "y", 'ى' to "a", 'ة' to "h", 'ء' to "'",
        ))
    }

    /** Lyric words of a line as [Word] with the index of the first character. */
    fun words(text: String): List<Word> = icuWords(text) ?: regexWords(text)

    /** Map one lyric word to acoustic model token indices, or empty when unalignable. */
    fun tokens(word: String): List<Int> = romanize(word).map { LABELS.indexOf(it) }.filter { it > 0 }

    /** Romanize one lyric word into uroman characters, or "" when it cannot be aligned. */
    fun romanize(word: String): String {
        if (word.isEmpty() || deferredScript.containsMatchIn(word)) return ""
        val output = StringBuilder()
        for (char in word.lowercase(Locale.ROOT).replace('’', '\'')) {
            when {
                char in 'a'..'z' || char == '\'' -> output.append(char)
                char in latinFixes -> output.append(latinFixes.getValue(char))
                char in tables -> output.append(tables.getValue(char))
                else -> {
                    // Diacritics and precomposed characters the tables do not list:
                    // decompose last so Cyrillic й/ё keep their own sounds.
                    for (part in Normalizer.normalize(char.toString(), Normalizer.Form.NFD).replace(marks, "")) {
                        when {
                            part in 'a'..'z' || part == '\'' -> output.append(part)
                            part in latinFixes -> output.append(latinFixes.getValue(part))
                            part in tables -> output.append(tables.getValue(part))
                        }
                    }
                }
            }
        }
        if (output.isEmpty() && word.any { it.isLetter() }) {
            val assisted = icuTransliterate(word.lowercase(Locale.ROOT))
            if (assisted != null) {
                assisted.lowercase(Locale.ROOT).replace(marks, "")
                    .forEach { if (it in 'a'..'z' || it == '\'') output.append(it) }
            }
        }
        return output.toString()
    }

    private fun regexWords(text: String): List<Word> =
        wordPattern.findAll(text).map { Word(it.range.first, it.value) }.toList()

    private fun icuWords(text: String): List<Word>? = try {
        val iterator = android.icu.text.BreakIterator.getWordInstance(localeFor(text))
        iterator.setText(text)
        val words = mutableListOf<Word>()
        var start = iterator.first()
        var end = iterator.next()
        while (end != android.icu.text.BreakIterator.DONE) {
            val segment = text.substring(start, end)
            if (segment.any { it.isLetter() }) words += Word(start, segment)
            start = end
            end = iterator.next()
        }
        words.ifEmpty { null }
    } catch (_: Throwable) {
        // Local unit tests run without the Android ICU implementation.
        null
    }

    private fun localeFor(text: String): Locale {
        val scripts = text.map { Character.UnicodeScript.of(it.code) }.toSet()
        return when {
            Character.UnicodeScript.HAN in scripts -> Locale.CHINESE
            Character.UnicodeScript.HIRAGANA in scripts || Character.UnicodeScript.KATAKANA in scripts ->
                Locale.JAPANESE
            Character.UnicodeScript.HANGUL in scripts -> Locale.KOREAN
            Character.UnicodeScript.THAI in scripts -> Locale.forLanguageTag("th")
            else -> Locale.ROOT
        }
    }

    private fun icuTransliterate(text: String): String? {
        // android.icu.text.Transliterator only exists from API 29; minSdk is 24.
        if (Build.VERSION.SDK_INT < 29) return null
        return try {
            val type = Class.forName("android.icu.text.Transliterator")
            val transliterator = type.getMethod("getInstance", String::class.java)
                .invoke(null, "Any-Latin; Latin-ASCII")
            type.getMethod("transform", String::class.java).invoke(transliterator, text) as? String
        } catch (_: Throwable) {
            null
        }
    }
}
