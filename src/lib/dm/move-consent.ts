import type { Campaign } from "@/lib/db/campaigns";
import { getCurrentLocation, listLocations, type CampaignLocation } from "@/lib/db/locations";
import type { CampaignMessage } from "@/lib/db/messages";
import { followsWritten } from "@/lib/db/written-layout";
import type { CharacterSheet } from "@/lib/schemas/sheet";
import { LEAD_NOTE_PREFIX } from "@/lib/campaign-types";
import { arcTextTimeoutMs } from "@/lib/model-client";
import { requestUtilityMessage } from "@/lib/dm/model";
import { stripReasoningArtifacts } from "@/lib/story-prompt";
import { foldName } from "@/lib/language/text-logic";
import { fightBelongsTo } from "@/lib/dm/prepared-encounter-tool";
import { roomsAhead } from "@/lib/dm/written-places";
import {
  moveReaderSystem,
  parseMoveVerdicts,
  renderMoveQuestion,
  type MoveVerdict,
  type TableLine,
} from "@/lib/dm/move-consent-logic";

// Asking whether the players chose a move: the rim of move-consent-logic.ts.
// One short utility-model call, made only when the DM tries to take the
// party somewhere else, so a turn that stays put pays nothing for it.
//
// Like the claims reader it fails open: a reader that errors or answers
// something unreadable lets the move run as it always did, and says so in
// the log, naming the turn and never the text.

export function tableLines(history: readonly CampaignMessage[], sheets: readonly CharacterSheet[]): TableLine[] {
  return history.flatMap((message): TableLine[] => {
    if (message.authorType === "dm") {
      return [{ by: "dm", name: "", text: message.content }];
    }
    if (message.authorType === "player") {
      const name = sheets.find((sheet) => sheet.id === message.characterId)?.name ?? "";
      return [{ by: "player", name, text: message.content }];
    }
    return message.content.startsWith(LEAD_NOTE_PREFIX)
      ? [{ by: "lead", name: "", text: message.content.slice(LEAD_NOTE_PREFIX.length) }]
      : [];
  });
}

// Null when there is nothing to hold a move to (the story has not opened
// yet, the party is nowhere) or the reader could not be read.
export async function readMoveConsent(
  campaign: Campaign,
  input: {
    label: string;
    places: readonly string[];
    history: readonly CampaignMessage[];
    sheets: readonly CharacterSheet[];
    narration: string;
    called: boolean;
  },
): Promise<MoveVerdict[] | null> {
  const here = getCurrentLocation(campaign.id);
  const lines = tableLines(input.history, input.sheets);
  if (!here || !input.places.length || !lines.some((line) => line.by === "dm")) {
    return null;
  }
  const { message, error } = await requestUtilityMessage(
    campaign.settings,
    [
      { role: "system", content: moveReaderSystem(input.called) },
      {
        role: "user",
        content: renderMoveQuestion({
          here: here.name,
          places: input.places,
          lines,
          narration: input.narration,
          called: input.called,
        }),
      },
    ],
    { timeoutMs: arcTextTimeoutMs(), thinking: false, temperature: 0 },
  );
  const verdicts = error ? null : parseMoveVerdicts(stripReasoningArtifacts(String(message?.content ?? "")), input.places.length);
  if (!verdicts) {
    console.error(`[move-consent] ${input.label}: the reader ${error ? "call failed" : "gave no readable answer"}; the move runs unchecked`);
    return null;
  }
  if (process.env.DM_DEBUG) {
    console.log(`[dm-debug] move-consent ${input.label}: ${JSON.stringify(verdicts)}`);
  }
  return verdicts;
}

// The place a move_party call names, when it is somewhere else.
export function moveTarget(rawArguments: string, here: CampaignLocation | null): string | null {
  let name = "";
  try {
    const args = JSON.parse(rawArguments || "{}") as { name?: unknown } | null;
    name = typeof args?.name === "string" ? args.name.trim() : "";
  } catch {
    // Malformed arguments: the call fails on its own.
    return null;
  }
  return name && foldName(name) !== foldName(here?.name ?? "") ? name : null;
}

// Where a prepared fight waits, when that is a place on record other than
// the one the party stands in: the place's text calls it its fight, or the
// fight is named for the place ("Song on the Path of the Dead").
export function fightPlace(campaignId: string, rawArguments: string): string | null {
  let fight = "";
  try {
    const args = JSON.parse(rawArguments || "{}") as { name?: unknown } | null;
    fight = typeof args?.name === "string" ? args.name.trim() : "";
  } catch {
    return null;
  }
  const here = getCurrentLocation(campaignId);
  if (!fight || !here) {
    return null;
  }
  const wanted = ` ${foldName(fight)} `;
  const bare = (name: string) => foldName(name).replace(/^the /, "");
  const holds = (place: CampaignLocation) =>
    fightBelongsTo({ name: place.name, text: place.writtenLayout || place.layoutDescription }, fight) ||
    (bare(place.name).length >= 6 && wanted.includes(` ${bare(place.name)} `));
  if (holds(here)) {
    return null;
  }
  return listLocations(campaignId).find((place) => place.id !== here.id && holds(place))?.name ?? null;
}

// A written room one step on that the prose seems to describe although no
// move was made: worth asking about. Whether the party really went there is
// the reader's to say; this only keeps the question off ordinary turns.
export function placeTold(campaignId: string, narration: string): string | null {
  const here = getCurrentLocation(campaignId);
  if (!here) {
    return null;
  }
  const passages = narration.split(/\n{2,}/).filter((passage) => passage.trim().split(/\s+/).length >= 20);
  const ownText = here.writtenLayout || here.layoutDescription;
  return (
    roomsAhead(campaignId, here).find((room) =>
      passages.some(
        (passage) => followsWritten(passage, room.text, 0.4) && !(ownText.trim() && followsWritten(passage, ownText, 0.4)),
      ),
    )?.name ?? null
  );
}
