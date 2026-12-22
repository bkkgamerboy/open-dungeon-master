import { getDatabase, parseJson } from "@/lib/db/core";
import { repairedWeight } from "@/lib/content/item-weights";
import { heroJoins, partyIdOf } from "@/lib/db/party-identity";
import { keepVault, withVault } from "@/lib/db/party-vault";
import { normalizeParty, type PartyState } from "@/lib/dm/party-logic";

// Reading and writing the party record.
//
// One column on the campaign row rather than a table: there is exactly one
// party per campaign, it is replaced rather than accumulated, and it is
// hydrated onto every Campaign so the prompt and the panel read the same
// value. The functions here are for the callers that change it.

export function getParty(campaignId: string): PartyState {
  const row = getDatabase()
    .prepare(`SELECT party_json FROM campaigns WHERE id = ?`)
    .get(campaignId) as { party_json?: string } | undefined;
  return partyFromJson(row?.party_json ?? "", campaignId);
}

// The stored column read into a party, here and on every Campaign
// (src/lib/db/campaigns.ts), so both read the same value.
// (src/lib/db/campaigns.ts) with the party's vault among its boxes
// (src/lib/db/party-vault.ts).
export function partyFromJson(json: string, campaignId: string): PartyState {
  return withVault(campaignId, withRepairedWeights(normalizeParty(parseJson(json, null))));
}

// The shared pack keeps the per-unit weight of what was put in it, so a dart
// stashed from a sheet an old pack weighed (issue #205) carries 14 lb; that
// one number is put right on read and saved with the next change.
function withRepairedWeights(party: PartyState): PartyState {
  if (!party.inventory.some((item) => item.weight !== undefined)) {
    return party;
  }
  const inventory = party.inventory.map((item) => {
    const weight = repairedWeight(item.name, item.weight);
    if (weight === item.weight) {
      return item;
    }
    const line = { ...item };
    delete line.weight;
    return weight === undefined ? line : { ...line, weight };
  });
  return { ...party, inventory };
}

export function setParty(campaignId: string, party: PartyState) {
  getDatabase()
    .prepare(`UPDATE campaigns SET party_json = ? WHERE id = ?`)
    .run(JSON.stringify(keepVault(campaignId, party)), campaignId);
}

// Read, change, write, in one place. Two engines touching the party at once
// (a hoard split while the DM edits the pack) cannot both write from the same
// stale copy, which is the whole reason the party is one record and not five
// sheets in the first place.
export function updateParty(
  campaignId: string,
  change: (party: PartyState) => PartyState,
): PartyState {
  const next = change(getParty(campaignId));
  setParty(campaignId, next);
  return next;
}

// A hero sits down at a new campaign. When they show it to be an older party's
// next one, what that party shares comes along: the pack, the common purse and
// the pack animals of its last campaign that had any. (The vault needs no
// carrying: it is the party's.) The old campaign keeps its own record, so
// opening it again finds it as it was left.
export function seatInParty(campaignId: string, hero: { libraryCharacterId: string | null; name: string }): void {
  if (!heroJoins(campaignId, hero)) {
    return;
  }
  const rows = getDatabase()
    .prepare(
      `SELECT c.id, c.party_json FROM campaigns c JOIN campaign_parties p ON p.campaign_id = c.id
       WHERE p.party_id = ? AND c.id <> ? AND c.kind = 'campaign' ORDER BY c.updated_at DESC, c.rowid DESC LIMIT 20`,
    )
    .all(partyIdOf(campaignId), campaignId) as Array<{ id: string; party_json: string | null }>;
  for (const row of rows) {
    const last = partyFromJson(row.party_json ?? "", row.id);
    if (!last.inventory.length && !last.copper && !last.packAnimals.length) {
      continue;
    }
    updateParty(campaignId, (current) => ({
      ...current,
      inventory: last.inventory,
      copper: last.copper,
      packAnimals: last.packAnimals.length ? last.packAnimals.map((animal) => ({ ...animal, hp: animal.maxHp })) : current.packAnimals,
      animalsLeftAt: null,
    }));
    return;
  }
}
