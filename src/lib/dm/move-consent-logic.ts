// Whether the party may be moved: the pure half (build 49). The party goes
// somewhere only when a player says so, or when the story carries them off
// against their will.
//
// Played for real (Odyssey of the Dragonlords, Dec 2026). "Ask Volkan about
// Xander and the Necropolis. And where a coin can be acquired" was answered
// in one sentence, and the same turn walked the party half a day into the
// mountains and into a harpy fight. The rules already forbade it; a rule in
// the prompt alone did not hold, so the server now asks before a move runs.
// src/lib/dm/move-consent.ts makes the one short model call that reads the
// players' words, in any language; what follows from it is decided here.
// Pure, so scripts/test-move-consent.mjs loads it directly.

import { z } from "zod";
import { replyJsonObject } from "../reply-json-logic.ts";

export const MOVE_VERDICTS = ["declared", "forced", "undeclared", "stays"] as const;
export type MoveVerdict = (typeof MOVE_VERDICTS)[number];

// The last things said at the table, oldest first.
export type TableLine = { by: "player" | "lead" | "dm"; name: string; text: string };

const PLAYER_LINES = 4;
const PLAYER_TEXT = 900;
const DM_TEXT = 1_500;
const NARRATION_TEXT = 2_500;

export type MoveQuestion = {
  here: string;
  // In the order the reply passes through them.
  places: readonly string[];
  lines: readonly TableLine[];
  // What the reply tells, which may be nothing.
  narration: string;
  // Whether the engine was asked to move them. Without that, the prose only
  // looks like an arrival, and it may be no move at all.
  called: boolean;
};

export const MOVE_READER_START = "You check one thing at a tabletop RPG table: whether the players chose to go";

export function moveReaderSystem(called: boolean): string {
  return `${MOVE_READER_START} where the game master is about to take their party. The messages may be in any language. Judge only the players' own words, never what the story or the game master would like to happen next.

For each numbered place answer one of:
- "declared": a player said, in their latest message, that they go there, or go on, leave, travel, follow someone, enter, retreat or return in a way that leads there, however briefly ("off we go", "north", "let's do it" in answer to an offer to set out, picking an option that is a move). Walking up to somebody or something counts for the spot it stands in. A destination a player set earlier and the party has not reached yet still counts when the latest message carries on with it, or when only a fight, a rest or a roll on the way came between. A place on the only way to a declared destination counts too.
- "forced": something in the story carries them there against their will at this moment: a fall, a capture, a current, a collapsing floor, a teleporting trap or spell.
- "undeclared": none of that. Asking about a place, how to reach it or what is needed there is not going there. Nor is talking to someone, taking or buying something, searching, resting, or preparing for a journey. An offer, an order or an invitation from a character in the story is nothing until a player takes it up. A place beyond the one the players chose is undeclared.${
    called
      ? ""
      : `
- "stays": the narration does not actually take the party there. They only see it, hear about it or talk about it.`
  }

Answer with exactly one JSON object and nothing else, one answer per place, in order: {"places":["declared"]}`;
}

function tail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `...${trimmed.slice(-max).trimStart()}`;
}

function head(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max).trimEnd()}...`;
}

// The latest exchange: the last few player lines and the last thing the DM
// told them, in the order they were said, with the lines this turn answers
// marked, since only those are "the latest message".
export function renderMoveQuestion(question: MoveQuestion): string {
  const lastDm = question.lines.map((line) => line.by).lastIndexOf("dm");
  const spoken = question.lines.map((line, index) => ({ line, index })).filter(({ line }) => line.by !== "dm");
  const kept = new Set(spoken.slice(-PLAYER_LINES).map(({ index }) => index));
  if (lastDm >= 0) {
    kept.add(lastDm);
  }
  // Everything after the DM last spoke is what is being answered.
  spoken.filter(({ index }) => index > lastDm).forEach(({ index }) => kept.add(index));
  const said = question.lines
    .map((line, index) => ({ line, index }))
    .filter(({ index }) => kept.has(index))
    .map(({ line, index }) => {
      if (line.by === "dm") {
        return `Game master: ${tail(line.text, DM_TEXT)}`;
      }
      const who = line.by === "lead" ? "The table's lead, directing the story" : `Player (${line.name || "a player"})`;
      return `${index > lastDm ? "LATEST " : ""}${who}: ${head(line.text, PLAYER_TEXT)}`;
    });
  const places = question.places.map((place, index) => `${index + 1}. ${place}`).join("\n");
  return `The party is at: ${question.here}
The game master is about to take them to:
${places}

What was said, oldest first:
<<<
${said.join("\n") || "(nothing yet)"}
>>>

The game master's narration, not shown to the players yet:
<<<
${tail(question.narration, NARRATION_TEXT) || "(none)"}
>>>`;
}

const replySchema = z.object({ places: z.array(z.enum(MOVE_VERDICTS)).max(20) });

// One verdict per place asked, or null when the reply cannot be read.
export function parseMoveVerdicts(raw: string, count: number): MoveVerdict[] | null {
  const reply = replySchema.safeParse(replyJsonObject(raw));
  return reply.success && reply.data.places.length === count ? reply.data.places : null;
}

// How many of the moves run: those up to the first one nobody chose. "stays"
// said of a move the engine was asked to make is no reason to make it.
export function movesAllowed(verdicts: readonly MoveVerdict[]): number {
  const stop = verdicts.findIndex((verdict) => verdict !== "declared" && verdict !== "forced");
  return stop < 0 ? verdicts.length : stop;
}

// Tools that start a fight or spend hours on the road: in a reply whose
// move is held they belong to the place the party never went to, wherever
// in the reply they stand.
export const ELSEWHERE_TOOLS: ReadonlySet<string> = new Set([
  "start_encounter",
  "run_prepared_encounter",
  "travel",
]);

// ---- what the model is told ----

export function heldMoveText(here: string, place: string): string {
  return `The party did not move: no player said they go to ${place}. They are still at ${here}, and the narration beside this call was not shown to the table. Do not call move_party for it again this turn. Answer what the players actually said, in full, at ${here}: a question to someone there gets that person's real answer in their own words, everything they know that was asked. Then stop at ${here} and leave the next step to the players; you may name setting out as one of their choices.`;
}

export function heldCallText(here: string): string {
  return `Not done: this call came with a move no player chose, so it was not run. The party is still at ${here}. Call it again only if it belongs to the scene at ${here}.`;
}

export function heldFightText(here: string, place: string): string {
  return `No fight was started: it waits at ${place || "a place the party has not gone to"}, no player said they go there, and the party is still at ${here}. Carry on the scene at ${here}, answer what the players said, and leave setting out to them.`;
}

export function toldMovePrompt(here: string, place: string): string {
  return `[System] Your narration takes the party to ${place}, but no player said they go there, so it was not shown to the table. The party is still at ${here}. Tell the moment again there: answer what the players actually said, in full, and stop at ${here}, leaving the next step to them. You may name setting out as one of their choices.`;
}
