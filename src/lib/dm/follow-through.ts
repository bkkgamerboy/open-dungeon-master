// A reply that leaves what a player declared half done: the pure half of
// the turn loop's two follow-through corrections (build 40). The claims
// reader (src/lib/dm/claims.ts) reads the reply; this module picks what the
// loop acts on and words the one corrective call for it. Pure, so
// scripts/test-follow-through.mjs loads it directly.
//
// Played for real (Deicide, Crossing the Seas, Nov 2026). "Have the party
// leave the room, then Swift disarms the trap" came back as the party
// leaving and "whether it is disarmed remains unresolved": the reply called
// move_party beside its prose, a location call beside narration ends the
// turn as bookkeeping, and the roll the model meant to make next never ran.
// A search the player had to ask for twice was told as "finds ancient
// charts along with six spell scrolls", and no grant_item call put one of
// them on a sheet or in the pack.

import type { NarrationClaim } from "./claims-logic.ts";

type Unresolved = Extract<NarrationClaim, { kind: "unresolved" }>;
type Gain = Extract<NarrationClaim, { kind: "gain" }>;

// Every tool that puts an item or coin in the party's hands. A turn that
// called any of them is taken to have handed its finds over: a reply that
// gave some of them is closer to right than a second call would make it,
// and naming each find against each call would rest on the model's
// spelling.
export const ITEM_TOOL_NAMES: ReadonlySet<string> = new Set([
  "grant_item",
  "modify_gold",
  "roll_treasure",
  "party_award",
  "party_stash",
  "purchase",
  "buy_item",
  "trade",
]);

export function unresolvedAttempts(claims: readonly NarrationClaim[]): Unresolved[] {
  return claims.filter((claim): claim is Unresolved => claim.kind === "unresolved");
}

// Whether any item tool ran this turn or is called in the reply being read.
export function itemToolCalled(calledTools: readonly string[]): boolean {
  return calledTools.some((name) => ITEM_TOOL_NAMES.has(name));
}

// The finds the narration hands over that no item tool did, this turn or in
// the reply being read.
export function ungrantedFinds(claims: readonly NarrationClaim[], calledTools: readonly string[]): Gain[] {
  if (itemToolCalled(calledTools)) {
    return [];
  }
  return claims.filter((claim): claim is Gain => claim.kind === "gain");
}

function names(characters: readonly string[], nameOf: (id: string) => string): string {
  const unique = [...new Set(characters.map((id) => (id === "party" ? "the party" : nameOf(id))))];
  return unique.length > 1 ? `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}` : unique[0] ?? "the party";
}

export function unresolvedPrompt(attempts: readonly Unresolved[], nameOf: (id: string) => string): string {
  const who = names(
    attempts.map((attempt) => attempt.character),
    nameOf,
  );
  return `[System] Your reply stopped before ${who}'s attempt was settled ("${attempts[0]?.quote ?? ""}"), so it was not shown to the table. A declared attempt is resolved in the reply that answers it. Call request_roll for it now, with the check and difficulty it needs (the adventure's own difficulty for its trap or lock when it gives one), and any tool the scene still needs; the tools your reply already called have run, so do not call them again. A search finds what the adventure writes for that place: when WORLD LORE shows its note only in part, call search_lore for the place too, and grant_item every find before you tell it. Then narrate the whole moment again, from what the players asked through to how the attempt went.`;
}

export function ungrantedPrompt(finds: readonly Gain[], nameOf: (id: string) => string): string {
  const items = [...new Set(finds.map((find) => `${find.item} (${find.character === "party" ? "the party" : nameOf(find.character)})`))].join("; ");
  return `[System] Your narration hands the party things no tool gave them: ${items}. Told but not granted, they are on no sheet and in no pack, so the narration was not shown to the table. Call grant_item now for every item found, with the character who found or took it (qty for several of one thing), modify_gold for coin, and party_stash only to stow something in the shared pack. Then narrate the moment again from the results, naming every find.`;
}
