import { getDatabase, parseJson } from "@/lib/db/core";
import { VAULT_PLACE, isVault, type StorageBox } from "@/lib/dm/pack-logic";
import { partyIdOf, sortParties } from "@/lib/db/party-identity";
import { MAX_PARTY_ITEMS, normalizeParty, type PartyState } from "@/lib/dm/party-logic";

// The party vault (build 45): one box that goes wherever the heroes go. It
// belongs to the party, not to any one campaign, so what is put away in one
// story is there in the next these heroes play, and another party's is not
// (build 46, src/lib/db/party-identity.ts). The table's `user_id` holds the
// party's id; the first party's is its owner's, as build 45 wrote it.
// Everything that reads
// a party finds it among party.storage as a box whose place is the vault;
// this module is the one place that knows it is kept somewhere else.
//
// The boxes rented in towns before it are emptied into it the first time
// their campaign is read, so nothing is left behind in a finished story.

function ensureTable() {
  getDatabase().exec(
    `CREATE TABLE IF NOT EXISTS party_vaults (user_id TEXT PRIMARY KEY, vault_json TEXT NOT NULL)`,
  );
}

function readVault(partyId: string): StorageBox {
  ensureTable();
  const row = getDatabase().prepare(`SELECT vault_json FROM party_vaults WHERE user_id = ?`).get(partyId) as
    | { vault_json: string }
    | undefined;
  const kept = normalizeParty({ storage: [{ ...(parseJson<Record<string, unknown> | null>(row?.vault_json ?? "", null) ?? {}), place: VAULT_PLACE }] });
  return kept.storage[0] ?? { place: VAULT_PLACE, inventory: [], copper: 0 };
}

function writeVault(partyId: string, vault: StorageBox) {
  ensureTable();
  getDatabase()
    .prepare(`INSERT INTO party_vaults (user_id, vault_json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET vault_json = excluded.vault_json`)
    .run(partyId, JSON.stringify({ inventory: vault.inventory, copper: vault.copper }));
}

// A stored party with its vault among its boxes. A town box still
// holding things empties into the vault here, unless the vault has no room.
export function withVault(campaignId: string, given: PartyState): PartyState {
  let stored = given;
  if (sortParties(campaignId)) {
    // Sorting may have handed a copied pack back (party-identity.ts).
    const row = getDatabase().prepare(`SELECT party_json FROM campaigns WHERE id = ?`).get(campaignId) as { party_json: string | null } | undefined;
    stored = normalizeParty(parseJson(row?.party_json ?? "", null));
  }
  const partyId = partyIdOf(campaignId);
  if (!partyId) {
    return stored;
  }
  let vault = readVault(partyId);
  const boxes = stored.storage.filter((box) => !isVault(box));
  const staying: StorageBox[] = [];
  for (const box of boxes) {
    if (vault.inventory.length + box.inventory.length > MAX_PARTY_ITEMS) {
      staying.push(box);
      continue;
    }
    vault = { ...vault, inventory: [...vault.inventory, ...box.inventory], copper: vault.copper + box.copper };
  }
  if (staying.length !== boxes.length) {
    getDatabase().transaction(() => {
      writeVault(partyId, vault);
      getDatabase().prepare(`UPDATE campaigns SET party_json = ? WHERE id = ?`).run(JSON.stringify({ ...stored, storage: staying }), campaignId);
    })();
  }
  return { ...stored, storage: [vault, ...staying] };
}

// The party to store on the campaign, its vault put away where it is kept.
export function keepVault(campaignId: string, party: PartyState): PartyState {
  const vault = party.storage.find(isVault);
  const partyId = vault ? partyIdOf(campaignId) : null;
  if (vault && partyId) {
    writeVault(partyId, vault);
  }
  return { ...party, storage: party.storage.filter((box) => !isVault(box)) };
}
