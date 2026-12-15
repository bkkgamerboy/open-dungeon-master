// Who the party is talking to this turn, and what the DM is shown about
// them (build 44). Pure and free of "@/" imports, so
// scripts/test-build44-conversation.mjs loads it directly;
// src/lib/dm/turn.ts orders the NPC roster with it and
// src/lib/dm/context-retrieval.ts brings their notes into WORLD LORE.
//
// Played for real (Deicide, Vorelion, Dec 2026): Swift saved Rusefelt in
// the arena and asked him who wanted him dead. The pack writes Rusefelt as a
// rebel leader and Vinston Hill Church's friend; the DM had him say "I don't
// know" four times, roll a 28 on Persuasion for nothing, and call Vinston a
// name that merely "came to mind". The DM never had Rusefelt in front of it:
// the roster cut each NPC's line to 120 characters and kept the first twenty
// NPCs by name, so a cast of more than twenty lost everyone late in the
// alphabet; and WORLD LORE picked notes by the player's words, which were
// "Is he a possible victim?" and named nobody. So an NPC the party is
// talking to, or about, now leads the roster with their whole line, and the
// notes about them ride the turn.
//
// An NPC is in the conversation when the players' newest words name them, or
// the DM reply those words answer does (the one who just spoke, and whoever
// they spoke about). Names are read as a player types them: any case, a
// full name, an alias, or the first word of a longer name ("vinston" for
// Vinston Hill Church) when no one else at the table shares it, and one
// typing slip in a long name ("vinstone").

import type { TableLanguage } from "../schemas/game-settings-options.ts";
import { stopWordsFor } from "../language/language.ts";
import { foldName, words } from "../language/text-logic.ts";

// At most this many NPCs are in the conversation at once: the one talking
// and the one or two being talked about.
export const CONVERSATION_MAX = 3;
// Each of them brings at most this many notes, and all of them together at
// most PARTNER_LORE_MAX, so a cast that fills every note cannot crowd out
// the place the party stands in.
export const PARTNER_LORE_PER_NPC = 3;
export const PARTNER_LORE_MAX = 5;
// The roster line of an NPC in the conversation shows its whole trait (a
// pack writes up to 500 characters); everyone else keeps the short line.
export const TRAIT_SHORT = 120;
export const TRAIT_FULL = 500;
// How much of the DM reply is read for names: the end of a long reply is
// where the one talking stands.
const REPLY_CHARS = 4_000;

// Words that open a name without being one ("the Chief Jailer", "Old
// Pike", "Grand Magus Merlin").
const TITLE_WORDS = new Set([
  "the", "a", "an", "old", "young", "chief", "captain", "master", "mistress", "lord", "lady", "sir", "dame", "grand",
  "high", "king", "queen", "prince", "princess", "brother", "sister", "father", "mother", "mr", "mrs", "ms", "dr",
  "doctor", "professor", "emperor", "empress", "magus", "saint", "st", "uncle", "aunt", "elder", "sergeant", "guard",
]);

export type RosterName = { name: string; aliases?: readonly string[] };
export type ExchangeMessage = { authorType: string; content: string };
export type Exchange = { ask: string; reply: string };

// The exchange this turn answers: the players' newest lines (up to three,
// as retrieval reads them) and the DM reply just before them. A turn with
// no new player line (a follow-up) reads the newest DM reply alone.
export function latestExchange(history: readonly ExchangeMessage[]): Exchange {
  const asked: string[] = [];
  let reply = "";
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message.authorType === "player") {
      if (asked.length < 3) {
        asked.unshift(message.content.slice(0, 400));
      }
    } else if (message.authorType === "dm") {
      reply = message.content.slice(-REPLY_CHARS);
      break;
    }
  }
  return { ask: asked.join("\n"), reply };
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  if (Math.abs(a.length - b.length) > 1) {
    return false;
  }
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) {
      return false;
    }
    if (a.length > b.length) {
      i += 1;
    } else if (b.length > a.length) {
      j += 1;
    } else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

type Spellings = {
  // Whole names and aliases, folded, matched as a run of words.
  phrases: string[][];
  // The one word a longer name goes by, folded, when nobody else shares it.
  short: string | null;
};

function spellingsOf(npc: RosterName, shared: ReadonlyMap<string, number>, stop: ReadonlySet<string>): Spellings {
  const phrases = [npc.name, ...(npc.aliases ?? [])]
    .map((name) => words(foldName(name)))
    .filter((phrase) => phrase.length > 0);
  const own = words(foldName(npc.name));
  const first = own.find((word) => !TITLE_WORDS.has(word));
  const short =
    own.length > 1 && first && first.length >= 4 && !stop.has(first) && (shared.get(first) ?? 0) === 1 ? first : null;
  return { phrases, short };
}

// The words of a text as names are compared: folded, and a possessive
// read as the name it belongs to ("Rusefelt's eyes").
function nameWords(text: string): string[] {
  return words(foldName(text)).map((word) => word.replace(/'s$/, ""));
}

// How many times the text names this NPC, and where it first does.
function mentions(text: string, spellings: Spellings, fuzzy: boolean): { count: number; first: number } {
  const said = nameWords(text);
  let count = 0;
  let first = -1;
  const note = (at: number) => {
    count += 1;
    if (first === -1 || at < first) {
      first = at;
    }
  };
  for (let at = 0; at < said.length; at += 1) {
    let matched = false;
    for (const phrase of spellings.phrases) {
      if (phrase.every((word, offset) => said[at + offset] === word)) {
        note(at);
        at += phrase.length - 1;
        matched = true;
        break;
      }
    }
    if (matched) {
      continue;
    }
    const word = said[at];
    const single = spellings.phrases.filter((phrase) => phrase.length === 1).map((phrase) => phrase[0]);
    const targets = spellings.short ? [spellings.short, ...single] : single;
    if (targets.includes(word)) {
      note(at);
    } else if (fuzzy && word.length >= 6 && targets.some((target) => target.length >= 6 && editDistanceAtMostOne(word, target))) {
      note(at);
    }
  }
  return { count, first };
}

function sharedFirstWords(npcs: readonly RosterName[]): Map<string, number> {
  const shared = new Map<string, number>();
  for (const npc of npcs) {
    const seen = new Set<string>();
    for (const word of words(foldName(npc.name))) {
      if (!seen.has(word)) {
        seen.add(word);
        shared.set(word, (shared.get(word) ?? 0) + 1);
      }
    }
  }
  return shared;
}

// The NPCs in the conversation, by name, most relevant first: those the
// players' words name, in the order they name them, then those the DM reply
// names, the most named first.
export function conversationPartners(
  npcs: readonly RosterName[],
  exchange: Exchange,
  language: TableLanguage = "english",
  max = CONVERSATION_MAX,
): string[] {
  if (!npcs.length || (!exchange.ask && !exchange.reply)) {
    return [];
  }
  const stop = stopWordsFor(language);
  const shared = sharedFirstWords(npcs);
  const asked: Array<{ name: string; first: number }> = [];
  const replied: Array<{ name: string; count: number; first: number }> = [];
  for (const npc of npcs) {
    const spellings = spellingsOf(npc, shared, stop);
    const inAsk = exchange.ask ? mentions(exchange.ask, spellings, true) : { count: 0, first: -1 };
    if (inAsk.count) {
      asked.push({ name: npc.name, first: inAsk.first });
      continue;
    }
    const inReply = exchange.reply ? mentions(exchange.reply, spellings, false) : { count: 0, first: -1 };
    if (inReply.count) {
      replied.push({ name: npc.name, count: inReply.count, first: inReply.first });
    }
  }
  asked.sort((a, b) => a.first - b.first);
  replied.sort((a, b) => b.count - a.count || a.first - b.first);
  return [...asked, ...replied].slice(0, Math.max(0, max)).map((entry) => entry.name);
}

// The roster as the prompt lists it: the NPCs in the conversation first,
// then those where the party stands, then everyone else in their own order.
// The prompt keeps the first twenty, so whoever matters now is never the
// one cut for coming late in the alphabet.
export function orderRoster<T extends { name: string; location?: string }>(
  roster: readonly T[],
  partners: readonly string[],
  location = "",
): Array<T & { inConversation: boolean }> {
  const rank = new Map(partners.map((name, index) => [foldName(name), index]));
  const here = foldName(location);
  const tier = (npc: T) =>
    rank.has(foldName(npc.name)) ? 0 : here && npc.location && foldName(npc.location) === here ? 1 : 2;
  return roster
    .map((npc, index) => ({ npc, index }))
    .sort(
      (a, b) =>
        tier(a.npc) - tier(b.npc) ||
        (rank.get(foldName(a.npc.name)) ?? 0) - (rank.get(foldName(b.npc.name)) ?? 0) ||
        a.index - b.index,
    )
    .map(({ npc }) => ({ ...npc, inConversation: rank.has(foldName(npc.name)) }));
}

// An NPC's trait on their roster line: the short line as it always was,
// or the whole trait for someone in the conversation.
export function rosterTrait(trait: string, inConversation: boolean): string {
  return trait.slice(0, inConversation ? TRAIT_FULL : TRAIT_SHORT);
}

export type LoreAbout = { id: string; title: string; tags: readonly string[]; body: string };

// The notes about the NPCs in the conversation, most telling first: a note
// whose title or tags name one of them (their own note), then the notes that
// talk about them most. Each NPC brings at most PARTNER_LORE_PER_NPC, all of
// them PARTNER_LORE_MAX, and a note comes once, for the first NPC it is
// about. `reason` says whose note it is, for the context inspector.
export function loreAboutPartners(
  entries: readonly LoreAbout[],
  partners: readonly RosterName[],
  language: TableLanguage = "english",
): Array<{ id: string; reason: string }> {
  if (!partners.length || !entries.length) {
    return [];
  }
  const stop = stopWordsFor(language);
  const shared = sharedFirstWords(partners);
  const out: Array<{ id: string; reason: string }> = [];
  const taken = new Set<string>();
  for (const partner of partners) {
    const spellings = spellingsOf(partner, shared, stop);
    const scored = entries
      .filter((entry) => !taken.has(entry.id))
      .map((entry, order) => {
        const named = mentions(`${entry.title} ${entry.tags.join(" ")}`, spellings, false).count > 0;
        const body = mentions(entry.body, spellings, false).count;
        return { entry, order, named, body };
      })
      .filter((item) => item.named || item.body > 0)
      .sort((a, b) => Number(b.named) - Number(a.named) || b.body - a.body || a.order - b.order)
      .slice(0, PARTNER_LORE_PER_NPC);
    for (const item of scored) {
      if (out.length >= PARTNER_LORE_MAX) {
        return out;
      }
      taken.add(item.entry.id);
      out.push({
        id: item.entry.id,
        reason: item.named ? `about ${partner.name}, in this conversation` : `names ${partner.name}, in this conversation`,
      });
    }
  }
  return out;
}
