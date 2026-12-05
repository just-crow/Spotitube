import json
import sys
from faster_whisper import WhisperModel

model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", cpu_threads=6)
segments, _ = model.transcribe(sys.argv[2], word_timestamps=True, condition_on_previous_text=False)
print(json.dumps([
    {"text": word.word, "time": word.start, "endTime": word.end, "confidence": word.probability}
    for segment in segments for word in segment.words
], ensure_ascii=True))
