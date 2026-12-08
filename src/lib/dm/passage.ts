// The passage of a long text that answers a query (issue #302).
//
// A lore entry can run to twenty thousand characters and search_lore used
// to show its first four hundred, which is the heading and the weather. This
// splits a body into passages (paragraphs, or windows of a long paragraph)
// and returns the one the caller's scorer likes best, so the detail the
// model asked about is the detail it reads. The scorer is passed in: the
// search owns its lexical model and this module stays dependency-free.

export const PASSAGE_CHARS = 400;

export function splitPassages(body: string, max = PASSAGE_CHARS): string[] {
  const text = body.replace(/\r\n/g, "\n").trim();
  if (!text) {
    return [];
  }
  const out: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    const flat = paragraph.replace(/\s+/g, " ").trim();
    if (!flat) {
      continue;
    }
    if (flat.length <= max) {
      out.push(flat);
      continue;
    }
    // A long paragraph is walked in windows that end at a sentence when one
    // is near, so a passage reads as prose rather than as a cut.
    let at = 0;
    while (at < flat.length) {
      let end = Math.min(flat.length, at + max);
      if (end < flat.length) {
        const stop = flat.lastIndexOf(". ", end);
        if (stop > at + max / 2) {
          end = stop + 1;
        }
      }
      out.push(flat.slice(at, end).trim());
      at = end;
    }
  }
  return out;
}

// The best passage, or the head when nothing scores: a query that names
// nothing in the text still gets the entry's opening, as before.
export function bestPassage(body: string, score: (passage: string) => number, max = PASSAGE_CHARS): string {
  const passages = splitPassages(body, max);
  if (!passages.length) {
    return "";
  }
  let best = 0;
  let bestScore = 0;
  passages.forEach((passage, index) => {
    const value = score(passage);
    if (value > bestScore) {
      bestScore = value;
      best = index;
    }
  });
  const picked = passages[best];
  return picked.length > max ? `${picked.slice(0, max - 3)}...` : picked;
}

// The stretch of a long text around its best passage, up to `max`
// characters (build 42). One 400-character passage is the right answer to a
// search_lore query, but a turn's lore excerpt has room for more, and the
// detail the moment needs is often a line or two past the one that matched:
// "2nd, Workshop" sat four lines below the tower's name in a pack's note on
// the ruins, and the DM, shown only the tower's first lines, searched an
// invented landing and found nothing (Deicide, Gambler's Cove, Dec 2026).
// The passages either side of the best are added in turn, the next one
// first, while they fit (one side alone once the other is used up or too
// long); a cut is marked at either end. With nothing scoring, the head of
// the text is the best passage, as before.
export function passageWindow(body: string, score: (passage: string) => number, max: number): string {
  const size = Math.max(1, Math.min(PASSAGE_CHARS, max));
  const passages = splitPassages(body, size);
  if (!passages.length) {
    return "";
  }
  let best = 0;
  let bestScore = 0;
  passages.forEach((passage, index) => {
    const value = score(passage);
    if (value > bestScore) {
      bestScore = value;
      best = index;
    }
  });
  if (passages[best].length > max) {
    return `${passages[best].slice(0, Math.max(0, max - 3))}...`;
  }
  // Room for the cut marks, so the window never runs past max.
  const room = max - 8;
  let low = best;
  let high = best;
  let used = passages[best].length;
  let forward = true;
  for (;;) {
    const next = high + 1 < passages.length ? passages[high + 1].length + 1 : Infinity;
    const previous = low > 0 ? passages[low - 1].length + 1 : Infinity;
    const nextFits = used + next <= room;
    const previousFits = used + previous <= room;
    if (!nextFits && !previousFits) {
      break;
    }
    if (nextFits && (forward || !previousFits)) {
      high += 1;
      used += next;
    } else {
      low -= 1;
      used += previous;
    }
    forward = !forward;
  }
  const text = passages.slice(low, high + 1).join("\n");
  return `${low > 0 ? "... " : ""}${text}${high < passages.length - 1 ? " ..." : ""}`;
}
