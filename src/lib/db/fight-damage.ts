import { getDatabase } from "@/lib/db/core";

// What each character's spells and features took off the enemies in one fight
// (build 46). A weapon hit is read off its own dice card, stamped as landed.
// A spell with a save cannot be: its card shows the dice before the save, and
// one Fireball's roll lands on six goblins, so a cleric who burned a room with
// Spirit Guardians read "0 dealt". Those are counted here as they land, after
// the save and the resistances, under whoever cast them.

function ensureTable() {
  getDatabase().exec(
    `CREATE TABLE IF NOT EXISTS fight_damage (encounter_id TEXT NOT NULL, character_id TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (encounter_id, character_id))`,
  );
}

export function creditDamage(encounterId: string, characterId: string | null | undefined, amount: number): void {
  if (!characterId || !(amount > 0)) {
    return;
  }
  ensureTable();
  getDatabase()
    .prepare(
      `INSERT INTO fight_damage (encounter_id, character_id, amount) VALUES (?, ?, ?)
       ON CONFLICT(encounter_id, character_id) DO UPDATE SET amount = amount + excluded.amount`,
    )
    .run(encounterId, characterId, Math.floor(amount));
}

export function creditedDamage(encounterId: string): Record<string, number> {
  ensureTable();
  const rows = getDatabase().prepare(`SELECT character_id, amount FROM fight_damage WHERE encounter_id = ?`).all(encounterId) as Array<{
    character_id: string;
    amount: number;
  }>;
  return Object.fromEntries(rows.map((row) => [row.character_id, row.amount]));
}
