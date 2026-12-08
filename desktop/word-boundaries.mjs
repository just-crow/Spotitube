/** Match known lyrics in order and recover short gaps between reliable word anchors. */
export function applyWordBoundaries(lines, heard, wordsFor, tokensFor, shift = 0) {
  const key = text => tokensFor(text).join(',');
  const reference = lines.flatMap((line, row) => {
    const words = wordsFor(line.text);
    return words.map((word, i) => ({
      row, key: key(word.text ?? word[0]), text: line.text.slice(i ? word.index : 0, words[i + 1]?.index),
    }));
  });
  const words = heard.map(word => ({ ...word, key: key(word.text) }));
  const width = words.length + 1;
  if (!reference.length || !words.length || width * (reference.length + 1) > 3_000_000) return lines;
  const table = new Uint16Array(width * (reference.length + 1));
  for (let i = reference.length - 1; i >= 0; i--) {
    for (let j = words.length - 1; j >= 0; j--) {
      const at = i * width + j;
      const match = reference[i].key && reference[i].key === words[j].key && words[j].confidence >= 0.45;
      table[at] = Math.max(table[at + 1], table[at + width], match ? 1 + table[at + width + 1] : 0);
    }
  }
  const anchors = [];
  for (let i = 0, j = 0; i < reference.length && j < words.length;) {
    const at = i * width + j;
    if (reference[i].key && reference[i].key === words[j].key && words[j].confidence >= 0.45 &&
        table[at] === 1 + table[at + width + 1]) {
      anchors.push([i++, j++]);
    } else if (table[at + width] >= table[at + 1]) i++;
    else j++;
  }
  const mapped = new Map(anchors);
  for (let i = 1; i < anchors.length; i++) {
    const [left, start] = anchors[i - 1], [right, end] = anchors[i];
    if (right - left !== end - start || right - left > 4 || words[end].endTime - words[start].time > 3) continue;
    for (let gap = 1; gap < right - left; gap++) mapped.set(left + gap, start + gap);
  }
  const timed = Array.from({ length: lines.length }, () => []);
  reference.forEach((word, index) => {
    const boundary = words[mapped.get(index)];
    timed[word.row].push(boundary
      ? { text: word.text, time: boundary.time - shift, endTime: boundary.endTime - shift }
      : null);
  });
  return lines.map((line, i) => {
    const row = timed[i];
    if (line.words?.length || !row.length || row.some(word => !word)) return line;
    const start = row[0].time;
    const next = lines.slice(i + 1).find(candidate => candidate.time > line.time)?.time;
    if (start < line.time - 1 || (next != null && row.at(-1).endTime > next + 1)) return line;
    return { ...line, words: row };
  });
}
