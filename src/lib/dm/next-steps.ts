// What the players could do next, at the end of every scene (build 45). A
// prepared adventure's DM would settle a question ("nobody here knows of
// him") and stop, and a player with no lead left has nowhere to go. The DM is
// told to close with two or three choices; when it stops without them, one
// small call writes them from what the players already know.
//
// The pure half (what counts as choices, whether a reply needs them, when an
// adventure is over) is what scripts/test-build45.mjs loads.

import type { Campaign } from "@/lib/db/campaigns";
import { getCampaignById, allocateSeq } from "@/lib/db/campaigns";
import { getDatabase } from "@/lib/db/core";
import { getActiveEncounter } from "@/lib/db/encounters";
import { getCurrentLocation } from "@/lib/db/locations";
import { insertCampaignMessage } from "@/lib/db/messages";
import type { DmTurn } from "@/lib/db/dm-turns";
import { publishWithSeq } from "@/lib/events";
import { arcTextTimeoutMs } from "@/lib/model-client";
import { stripReasoningArtifacts } from "@/lib/story-prompt";
import { arcIsPrepared, nextSketchAct, type StoryArc } from "@/lib/dm/arc-logic";
import { withLanguage } from "@/lib/dm/table-language-logic";
import { requestUtilityMessage } from "@/lib/dm/model";
import { activeBeat, openWaypoints } from "@/lib/dm/waypoint-logic";

export const NEXT_STEPS_HEADING = "What next?";

const CHOICE = /^\s*(?:[-•*–]|\d+[.)])\s+\S/;

// Whether a reply already closes with choices: two list lines among its last.
export function offersChoices(text: string): boolean {
  const lines = text.trim().split("\n").filter((line) => line.trim());
  return lines.slice(-6).filter((line) => CHOICE.test(line)).length >= 2;
}

// Whether a reply leaves the players with nothing to go on. A line of
// dialogue that ends in a question is a conversation: the answer is what
// comes next.
export function stopsDead(text: string): boolean {
  const tail = text.trim();
  return Boolean(tail) && !offersChoices(tail) && !/\?\s*["”»’']\s*$/.test(tail);
}

// The choices in a model's reply, at most three, one line each.
export function choicesFrom(reply: string): string[] {
  return reply
    .split("\n")
    .filter((line) => CHOICE.test(line))
    .map((line) => line.replace(/^\s*(?:[-•*–]|\d+[.)])\s+/, "").replace(/\*\*/g, "").trim())
    .filter((line) => line.length > 3 && line.length <= 200)
    .slice(0, 3);
}

export function choicesText(choices: readonly string[]): string {
  return `**${NEXT_STEPS_HEADING}**\n${choices.map((choice) => `- ${choice}`).join("\n")}`;
}

// A prepared adventure with every beat played and no act still to come.
export function adventureOver(arc: StoryArc | null | undefined): boolean {
  return Boolean(
    arc && arc.beats.length && arcIsPrepared(arc) && !arc.beats.some((beat) => beat.status === "active" || beat.status === "pending") && !nextSketchAct(arc),
  );
}

export const ADVENTURE_OVER =
  "The adventure is complete: every part of its story has been played. You can tie up loose ends, rest, shop and level up here for as long as you like. When you are done, end the campaign under Setup; your heroes, the party vault, the shared pack, the purse and the animals go on to the next one.";

const WRITER = `You help the players of a tabletop RPG who may not know what to do next. From the game master's latest narration and the notes, write two or three things the party could do now.
Rules:
- One line each, starting with "- ", at most 16 words, addressed to the players ("Ask the innkeeper about the missing cart").
- Each must be possible from where the party stands now, and different in kind from the others.
- At least one must move the adventure's current goal forward. The goal is secret: point at a person, place or thing the party already knows of that leads there. Never state the goal, name anyone or anywhere the narration and the notes marked "known" do not, or reveal a secret, a trap, an ambush or an outcome.
- No dice, no rules, no commentary. Only the lines.`;

// The choices this reply ends on, written when the DM left them out. Null
// when they are not wanted (a fight, a conversation, a reply that has them)
// or the call fails: the narration then stands as it was.
export async function missingChoices(campaignId: string, narration: string, turn: Pick<DmTurn, "id">): Promise<string | null> {
  const campaign = getCampaignById(campaignId);
  const arc = campaign?.storyArc;
  if (!campaign || !arc || campaign.status !== "active" || !stopsDead(narration) || getActiveEncounter(campaignId) || adventureOver(arc)) {
    return null;
  }
  const now = activeBeat(arc);
  const place = getCurrentLocation(campaignId);
  const notes = [
    place ? `Known: the party is at ${place.name}.${place.layoutDescription ? ` ${place.layoutDescription.slice(0, 600)}` : ""}` : "",
    now ? `Secret goal: ${now.beat.text}` : "",
    now && openWaypoints(now.beat).length ? `Secret steps still open: ${openWaypoints(now.beat).map((step) => step.text).join("; ")}` : "",
  ].filter(Boolean);
  const { message, error } = await requestUtilityMessage(
    campaign.settings,
    [
      { role: "system", content: withLanguage(WRITER, campaign.gameSettings.tableLanguage) },
      { role: "user", content: `${notes.join("\n")}\n\nThe narration:\n${narration.slice(-2400)}` },
    ],
    { timeoutMs: arcTextTimeoutMs(), thinking: false, temperature: 0.4 },
  );
  if (error) {
    console.error(`[next-steps] turn ${turn.id}: the call failed; the narration stands without choices`);
    return null;
  }
  const choices = choicesFrom(stripReasoningArtifacts(String(message?.content ?? "")));
  return choices.length >= 2 ? choicesText(choices) : null;
}

// Says once that a prepared adventure is finished, so its end does not read
// as the DM having nothing more to say.
export function announceAdventureOver(campaign: Pick<Campaign, "id">): void {
  if (getActiveEncounter(campaign.id) || !adventureOver(getCampaignById(campaign.id)?.storyArc)) {
    return;
  }
  const said = getDatabase()
    .prepare(`SELECT 1 FROM campaign_messages WHERE campaign_id = ? AND author_type = 'system' AND content = ? LIMIT 1`)
    .get(campaign.id, ADVENTURE_OVER);
  if (said) {
    return;
  }
  const seq = allocateSeq(campaign.id);
  const message = insertCampaignMessage({ campaignId: campaign.id, seq, authorType: "system", glyph: "cue-bell", content: ADVENTURE_OVER });
  publishWithSeq(campaign.id, seq, "message_added", { message });
}
