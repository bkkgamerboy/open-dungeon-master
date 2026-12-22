import { getDatabase, parseJson } from "@/lib/db/core";
import { normalizeParty } from "@/lib/dm/party-logic";

// Which party a campaign belongs to (build 46). In build 45 the vault and the
// pack were their owner's, so a new level 1 party opened its first campaign
// holding a level 18 party's gear. They are the party's now, and a party is
// known by its heroes: a new campaign is a new party until one of its heroes
// turns out to have travelled with another, and then it is that party's next
// campaign. Nobody has to name or pick a party.
//
// `settled` is 0 while a campaign may still turn out to be an older party's.

type Row = { party_id: string; settled: number };
type Campaign = { id: string; owner_user_id: string; status: string; party_json: string | null };

function ensureTables() {
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS campaign_parties (campaign_id TEXT PRIMARY KEY, party_id TEXT NOT NULL, settled INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS party_heroes (owner_id TEXT NOT NULL, hero TEXT NOT NULL, party_id TEXT NOT NULL, PRIMARY KEY (owner_id, hero));
  `);
}

const rowOf = (campaignId: string) =>
  getDatabase().prepare(`SELECT party_id, settled FROM campaign_parties WHERE campaign_id = ?`).get(campaignId) as Row | undefined;

const campaignOf = (campaignId: string) =>
  getDatabase().prepare(`SELECT id, owner_user_id, status, party_json FROM campaigns WHERE id = ?`).get(campaignId) as Campaign | undefined;

function keep(campaignId: string, partyId: string, settled: boolean) {
  getDatabase()
    .prepare(`INSERT INTO campaign_parties (campaign_id, party_id, settled) VALUES (?, ?, ?) ON CONFLICT(campaign_id) DO UPDATE SET party_id = excluded.party_id, settled = excluded.settled`)
    .run(campaignId, partyId, settled ? 1 : 0);
}

// A hero is their library character, and also their name: an ally saved to the
// library late, or saved twice, is still the same traveller.
const keysOf = (hero: { libraryCharacterId: string | null; name: string }) => [
  ...(hero.libraryCharacterId ? [`lib:${hero.libraryCharacterId}`] : []),
  ...(hero.name.trim() ? [`name:${hero.name.trim().toLowerCase()}`] : []),
];

function enrol(ownerId: string, keys: string[], partyId: string) {
  const add = getDatabase().prepare(`INSERT OR IGNORE INTO party_heroes (owner_id, hero, party_id) VALUES (?, ?, ?)`);
  for (const key of keys) {
    add.run(ownerId, key, partyId);
  }
}

// The players' own heroes in a campaign, and the allies from their library.
// Somebody the DM made up for one story does not tie two parties together.
function heroKeys(campaignId: string): string[] {
  const rows = getDatabase()
    .prepare(
      `SELECT library_character_id, name FROM character_sheets
       WHERE campaign_id = ? AND (is_companion IS NULL OR is_companion = 0 OR library_character_id IS NOT NULL)`,
    )
    .all(campaignId) as Array<{ library_character_id: string | null; name: string }>;
  return rows.flatMap((row) => keysOf({ libraryCharacterId: row.library_character_id, name: row.name }));
}

// The campaigns made before parties were told apart, sorted into parties once.
// Those that share a hero are one party. The party with the most campaigns
// keeps what build 45 kept for the owner, under the owner's id; any other
// gives back the copy of that party's pack it was handed at its start.
function sortOwner(ownerId: string, except?: string) {
  const db = getDatabase();
  if (db.prepare(`SELECT 1 FROM campaign_parties p JOIN campaigns c ON c.id = p.campaign_id WHERE c.owner_user_id = ? LIMIT 1`).get(ownerId)) {
    return;
  }
  const campaigns = (db
    .prepare(`SELECT id, owner_user_id, status, party_json FROM campaigns WHERE owner_user_id = ? AND kind = 'campaign' ORDER BY created_at ASC, rowid ASC`)
    .all(ownerId) as Campaign[]).filter((campaign) => campaign.id !== except);
  let groups: Array<{ keys: Set<string>; campaigns: Campaign[] }> = [];
  const nobody: Campaign[] = [];
  for (const campaign of campaigns) {
    const keys = new Set(heroKeys(campaign.id));
    if (!keys.size) {
      nobody.push(campaign);
      continue;
    }
    const joined = groups.filter((group) => [...keys].some((key) => group.keys.has(key)));
    const merged = {
      keys: new Set([...joined.flatMap((group) => [...group.keys]), ...keys]),
      campaigns: [...joined.flatMap((group) => group.campaigns), campaign],
    };
    groups = [...groups.filter((group) => !joined.includes(group)), merged];
  }
  // First of the largest: the groups stand in the order they last grew, so
  // the tie is settled by the oldest campaign.
  const age = (group: { campaigns: Campaign[] }) => Math.min(...group.campaigns.map((entry) => campaigns.indexOf(entry)));
  const main = [...groups].sort((a, b) => b.campaigns.length - a.campaigns.length || age(a) - age(b))[0];
  db.transaction(() => {
    for (const group of groups) {
      const partyId = group === main ? ownerId : crypto.randomUUID();
      enrol(ownerId, [...group.keys], partyId);
      for (const campaign of group.campaigns) {
        keep(campaign.id, partyId, true);
        if (group !== main && main) {
          returnCopiedPack(campaign, main.campaigns, campaigns);
        }
      }
    }
    for (const campaign of nobody) {
      const waiting = campaign.status === "lobby";
      keep(campaign.id, waiting ? crypto.randomUUID() : ownerId, !waiting);
      if (waiting && main) {
        returnCopiedPack(campaign, main.campaigns, campaigns);
      }
    }
  })();
}

// Build 45 copied the last campaign's pack and purse into each new one. Taken
// out again only where the whole copy is plainly there; the party it came from
// still has its own, so nothing is lost.
function returnCopiedPack(campaign: Campaign, from: Campaign[], order: Campaign[]) {
  const own = normalizeParty(parseJson(campaign.party_json ?? "", null));
  for (const source of [...from].reverse()) {
    if (order.indexOf(source) > order.indexOf(campaign)) {
      continue;
    }
    const theirs = normalizeParty(parseJson(source.party_json ?? "", null));
    if (!theirs.inventory.length && !theirs.copper) {
      continue;
    }
    const copies = new Map<string, number>();
    for (const item of theirs.inventory) {
      const line = JSON.stringify(item);
      copies.set(line, (copies.get(line) ?? 0) + 1);
    }
    const kept = own.inventory.filter((item) => {
      const line = JSON.stringify(item);
      const left = copies.get(line) ?? 0;
      copies.set(line, left - 1);
      return left <= 0;
    });
    const found = own.inventory.length - kept.length;
    const whole = theirs.inventory.length ? found >= Math.ceil(theirs.inventory.length * 0.8) : own.copper === theirs.copper;
    if (whole) {
      const copper = own.copper >= theirs.copper ? own.copper - theirs.copper : own.copper;
      getDatabase().prepare(`UPDATE campaigns SET party_json = ? WHERE id = ?`).run(JSON.stringify({ ...own, inventory: kept, copper }), campaign.id);
    }
    return;
  }
}

// Every hero of the owner's campaigns, put down under their party: one built
// at the table, or saved to the library later, never came in by a door that
// says who they are. Kept apart from the campaigns so that deleting a finished
// one does not make strangers of its heroes.
function enrolOwner(ownerId: string, except: string) {
  const rows = getDatabase()
    .prepare(`SELECT c.id, p.party_id FROM campaigns c JOIN campaign_parties p ON p.campaign_id = c.id WHERE c.owner_user_id = ? AND c.id <> ? ORDER BY c.created_at ASC, c.rowid ASC`)
    .all(ownerId, except) as Array<{ id: string; party_id: string }>;
  for (const row of rows) {
    enrol(ownerId, heroKeys(row.id), row.party_id);
  }
}

// Sorts the owner's campaigns if this one is not in a party yet; true when it
// did, and a party_json read before the call may be out of date.
export function sortParties(campaignId: string): boolean {
  ensureTables();
  const campaign = rowOf(campaignId) ? undefined : campaignOf(campaignId);
  if (campaign) {
    sortOwner(campaign.owner_user_id);
  }
  return Boolean(campaign);
}

// The party whose vault a campaign opens.
export function partyIdOf(campaignId: string): string | null {
  sortParties(campaignId);
  const held = rowOf(campaignId);
  if (held) {
    return held.party_id;
  }
  if (!campaignOf(campaignId)) {
    return null;
  }
  const fresh = crypto.randomUUID();
  keep(campaignId, fresh, false);
  return fresh;
}

// A campaign just made: a party of its own until its heroes say otherwise.
export function startParty(campaignId: string): void {
  ensureTables();
  const campaign = campaignOf(campaignId);
  if (campaign) {
    sortOwner(campaign.owner_user_id, campaignId);
    enrolOwner(campaign.owner_user_id, campaignId);
    keep(campaignId, crypto.randomUUID(), false);
  }
}

// A hero takes a seat. Answers true when this is how the campaign turned out
// to be an older party's, whose pack then comes along (src/lib/db/party.ts).
export function heroJoins(campaignId: string, hero: { libraryCharacterId: string | null; name: string }): boolean {
  const current = partyIdOf(campaignId);
  const campaign = campaignOf(campaignId);
  if (!current || !campaign) {
    return false;
  }
  enrolOwner(campaign.owner_user_id, campaignId);
  const keys = keysOf(hero);
  const find = getDatabase().prepare(`SELECT party_id FROM party_heroes WHERE owner_id = ? AND hero = ?`);
  const known = keys.map((key) => (find.get(campaign.owner_user_id, key) as { party_id: string } | undefined)?.party_id).find(Boolean);
  const own = normalizeParty(parseJson(campaign.party_json ?? "", null));
  const open = rowOf(campaignId)?.settled === 0 && campaign.status === "lobby" && !own.inventory.length && !own.copper;
  if (known && known !== current && open) {
    keep(campaignId, known, true);
    // Whoever sat down first is of that party too.
    getDatabase().prepare(`UPDATE party_heroes SET party_id = ? WHERE owner_id = ? AND party_id = ?`).run(known, campaign.owner_user_id, current);
    enrol(campaign.owner_user_id, keys, known);
    return true;
  }
  enrol(campaign.owner_user_id, keys, known ?? current);
  return false;
}
