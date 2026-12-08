// Text handling for forced alignment: lyric word segmentation and romanization into the
// MMS_FA label set. The acoustic model emits 29 columns: CTC blank, 27 uroman characters
// and a star column. Tokens must therefore be drawn from "-aienoutsrmkldghybpwcvjzf'qx".
import { createRequire } from 'node:module';

export const LABELS = "-aienoutsrmkldghybpwcvjzf'qx";
const require = createRequire(import.meta.url);

// Segmenter-based word extraction keeps CJK/Thai clusters apart; the regex fallback
// covers runtimes without Intl.Segmenter and every spaced script.
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined;
const wordPattern = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
const letterish = /\p{L}/u;

// Scripts the acoustic model handles only through real uroman transliteration, which the
// bundled tables and fallback do not reproduce faithfully yet. Word timing for these is
// deferred to the Whisper boundary pass; segmentation already keeps their words apart.
const deferredScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

// Latin letters that survive NFD unchanged plus their closest uroman spelling.
const latinFixes = {
  ł: 'l', ø: 'o', đ: 'dj', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ß: 'ss',
  ı: 'i', ħ: 'h', ŧ: 't', ƞ: 'n', ƙ: 'k', ƴ: 'y', ƈ: 'c', ƒ: 'f', ƶ: 'z',
};

// Cyrillic, Greek, Hebrew and Arabic tables use uroman-style digraphs so the romanized
// text matches what the MMS forced-alignment model was trained on. Empty values drop the
// character (soft and hard signs, for example).
const cyrillic = {
  а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', ђ: 'dj', ѓ: 'gj', е: 'e', ж: 'zh',
  з: 'z', ѕ: 'dz', и: 'i', і: 'i', ї: 'yi', й: 'j', ј: 'j', к: 'k', ќ: 'kj', л: 'l',
  љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'c',
  у: 'u', ў: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', џ: 'dz', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ё: 'yo',
};
const greek = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k',
  λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't',
  υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};
const hebrew = {
  א: 'a', ב: 'b', ג: 'g', ד: 'd', ה: 'h', ו: 'v', ז: 'z', ח: 'kh', ט: 't', י: 'y',
  ך: 'kh', כ: 'k', ל: 'l', ם: 'm', מ: 'm', ן: 'n', נ: 'n', ס: 's', ע: "'", ף: 'f',
  פ: 'p', ץ: 'ts', צ: 'ts', ק: 'q', ר: 'r', ש: 'sh', ת: 't',
};
const arabic = {
  ا: 'a', آ: 'a', أ: 'a', إ: 'a', ٱ: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h',
  خ: 'kh', د: 'd', ذ: 'dh', ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't',
  ظ: 'z', ع: "'", غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h',
  و: 'w', ي: 'y', ى: 'a', ة: 'h', ء: "'",
};
const tables = { ...cyrillic, ...greek, ...hebrew, ...arabic };

// Last resort for scripts without an explicit table (Georgian, Armenian, Devanagari, ...).
// Loaded lazily so the worker also runs when the optional dependency is missing.
let fallbackTransliterate;
function transliterate(text) {
  if (fallbackTransliterate !== undefined) return fallbackTransliterate?.(text);
  try {
    const pkg = require('transliteration');
    fallbackTransliterate = pkg?.transliterate ?? pkg?.default?.transliterate ?? null;
  } catch {
    fallbackTransliterate = null;
  }
  return fallbackTransliterate?.(text);
}

/** Romanize one lyric word into uroman characters, or '' when it cannot be aligned. */
export function romanizeWord(word) {
  if (!word || deferredScript.test(word)) return '';
  let out = '';
  for (const char of word.toLowerCase().replace('’', "'")) {
    if (/[a-z']/.test(char)) out += char;
    else if (char in latinFixes) out += latinFixes[char];
    else if (char in tables) out += tables[char];
    else {
      // Diacritics and precomposed characters the tables do not list: decompose them.
      // Decomposition happens last so Cyrillic й/ё keep their own sounds.
      for (const part of char.normalize('NFD').replace(/\p{M}/gu, '')) {
        if (/[a-z']/.test(part)) out += part;
        else if (part in latinFixes) out += latinFixes[part];
        else if (part in tables) out += tables[part];
      }
    }
  }
  if (!out && letterish.test(word)) {
    const assisted = transliterate(word.toLowerCase());
    if (assisted) out = [...assisted.toLowerCase().replace(/\p{M}/gu, '')]
      .filter(char => /[a-z']/.test(char)).join('');
  }
  return out;
}

/** Lyric words of a line as [{ index, text }] where text carries trailing punctuation. */
export function wordsFor(text) {
  if (segmenter) {
    const words = [...segmenter.segment(text)]
      .filter(part => part.isWordLike && letterish.test(part.segment))
      .map(part => ({ index: part.index, text: part.segment }));
    if (words.length) return words;
  }
  return [...text.matchAll(wordPattern)];
}

/** Map one lyric word to acoustic model token indices, or [] when it cannot be aligned. */
export function tokensFor(text) {
  return [...romanizeWord(text)].map(char => LABELS.indexOf(char)).filter(index => index > 0);
}
