import { getDatabase, parseJson } from "@/lib/db/core";
import { VAULT_PLACE, isVault, type StorageBox } from "@/lib/dm/pack-logic";
import { MAX_PARTY_ITEMS, normalizeParty, type PartyState } from "@/lib/dm/party-logic";

// The party vault (build 45): one box that goes wherever the heroes go. It
// belongs to the person who owns the campaigns, not to any one of them, so
// what is put away in one story is there in the next. Everything that reads
// a party finds it among party.storage as a box whose place is the vault;
// this module is the one place that knows it is kept somewhere else.
//
// The boxes rented in towns before it are emptied into it the first time
// their campaign is read, so nothing is left behind in a finished story.

type Owner = { owner_user_id: string; party_json: string | null; kind: string | null };

function ensureTable() {
  getDatabase().exec(
    `CREATE TABLE IF NOT EXISTS party_vaults (user_id TEXT PRIMARY KEY, vault_json TEXT NOT NULL)`,
  );
}

function readVault(userId: string): StorageBox {
  ensureTable();
  const row = getDatabase().prepare(`SELECT vault_json FROM party_vaults WHERE user_id = ?`).get(userId) as
    | { vault_json: string }
    | undefined;
  const kept = normalizeParty({ storage: [{ ...(parseJson<Record<string, unknown> | null>(row?.vault_json ?? "", null) ?? {}), place: VAULT_PLACE }] });
  return kept.storage[0] ?? { place: VAULT_PLACE, inventory: [], copper: 0 };
}

function writeVault(userId: string, vault: StorageBox) {
  ensureTable();
  getDatabase()
    .prepare(`INSERT INTO party_vaults (user_id, vault_json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET vault_json = excluded.vault_json`)
    .run(userId, JSON.stringify({ inventory: vault.inventory, copper: vault.copper }));
}

function ownerOf(campaignId: string): Owner | undefined {
  return getDatabase().prepare(`SELECT owner_user_id, party_json, kind FROM campaigns WHERE id = ?`).get(campaignId) as Owner | undefined;
}

// A stored party with its owner's vault among its boxes. A town box still
// holding things empties into the vault here, unless the vault has no room.
export function withVault(campaignId: string, stored: PartyState): PartyState {
  const owner = ownerOf(campaignId);
  if (!owner) {
    return stored;
  }
  let vault = readVault(owner.owner_user_id);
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
      writeVault(owner.owner_user_id, vault);
      getDatabase().prepare(`UPDATE campaigns SET party_json = ? WHERE id = ?`).run(JSON.stringify({ ...stored, storage: staying }), campaignId);
    })();
  }
  return { ...stored, storage: [vault, ...staying] };
}

// The party to store on the campaign, its vault put away where it is kept.
export function keepVault(campaignId: string, party: PartyState): PartyState {
  const vault = party.storage.find(isVault);
  const owner = vault ? ownerOf(campaignId) : undefined;
  if (vault && owner) {
    writeVault(owner.owner_user_id, vault);
  }
  return { ...party, storage: party.storage.filter((box) => !isVault(box)) };
}
