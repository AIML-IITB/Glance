// Text timing for speech: sentence splits and estimated word start times (karaoke subtitles).

/** Sentences with their character offset in the text. Each is generated separately so playback starts sooner. */
export function splitSentences(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  for (const m of text.matchAll(/[^.!?]+(?:[.!?]+|$)/g)) {
    const lead = m[0].length - m[0].trimStart().length;
    const s = m[0].trim();
    if (s) out.push({ text: s, at: m.index! + lead });
  }
  return out;
}

/** Start of each word in a sentence, as a character offset and as a fraction of the sentence (its estimated time). */
export function wordTimes(sentence: string): { at: number; frac: number }[] {
  return [...sentence.matchAll(/\S+/g)].map((m) => ({ at: m.index!, frac: m.index! / sentence.length }));
}
