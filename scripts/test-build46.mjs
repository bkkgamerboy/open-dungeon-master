// Build 46, asked for on 22 Dec 2026:
//   - a new party starts with its own vault and pack, an old party's heroes
//     bring theirs, and a party build 45 had already mixed in is sorted out;
//   - the after-fight card credits spells with a save to whoever cast them;
//   - Spiritual Weapon strikes from where it floats, and is dealt as a card;
//   - a standard class may join as a companion in any world;
//   - "a point you choose" is a place, not a choice of who burns (Fireball);
//   - a rogue's expertise in thieves' tools survives being saved.
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { combatKit, TRAINED } from "./lib/enforce-combat.mjs";
import { monsterKit } from "./lib/enforce-monsters.mjs";

const { test, finish } = suite("test-build46");
const world = await openWorld();
const kit = await combatKit(world);
const mk = await monsterKit(world, kit);
const { getDatabase } = await import("../src/lib/db/core.ts");
const campaigns = await import("../src/lib/db/campaigns.ts");
const party = await import("../src/lib/db/party.ts");
const identity = await import("../src/lib/db/party-identity.ts");
const { creditedDamage } = await import("../src/lib/db/fight-damage.ts");
const { deriveHand } = await import("../src/lib/battlemap/hand.ts");
const { turnFromEncounter } = await import("../src/lib/battlemap/hand-table.ts");
const { activePublicEncounter } = await import("../src/lib/db/encounter-view.ts");
const { arrangeHand } = await import("../src/lib/battlemap/hand-layout.ts");
const { handleAddCompanion } = await import("../src/lib/dm/companion-tools.ts");

const isabel = world.addHero({
  name: "Isabel", class: "cleric", level: 9, proficiencies: TRAINED, maxHp: 90, ac: 18, acOverride: true, speed: 30,
  abilities: { wis: 20 },
  spellcasting: { ability: "wis", slots: { 2: { max: 3, used: 0 }, 3: { max: 3, used: 0 }, 4: { max: 3, used: 0 } }, prepared: ["Spiritual Weapon", "Spirit Guardians", "Fireball"], known: [], cantrips: ["Sacred Flame"] },
});
const bruce = world.addHero({ name: "Bruce", class: "fighter", level: 9, proficiencies: TRAINED, maxHp: 90, ac: 18, acOverride: true, speed: 30, equipment: [{ name: "Longsword", qty: 1, equipped: true }] });

async function stage(count, spots) {
  await kit.endFight();
  world.patch(isabel.id, { currentHp: 90, conditions: [], conditionMeta: {} });
  await kit.fight(count, { heroFaces: { [isabel.id]: 19, [bruce.id]: 10 }, enemyFace: 2 });
  for (const enemy of world.enemies()) kit.setEnemy(enemy.id, { ac: 5, maxHp: 200, currentHp: 200 });
  kit.place(isabel.id, 1, 1);
  kit.place(bruce.id, 1, 14);
  const enemies = world.enemies();
  enemies.forEach((enemy, index) => kit.place(enemy.id, ...spots[index]));
  kit.giveTurn(isabel.id);
  return enemies;
}
const floating = (rounds, extra = {}) => ({ conditions: ["spiritual weapon"], conditionMeta: { "spiritual weapon": { rounds, spell: "Spiritual Weapon", slotLevel: 2, source: isabel.id, ...extra } } });
const spot = () => world.sheet(isabel.id).conditionMeta["spiritual weapon"]?.floatsAt;
const beside = (at, x, y) => Math.max(Math.abs(at.x - x), Math.abs(at.y - y)) === 1;
const handOf = (sheet) => deriveHand(sheet, turnFromEncounter(activePublicEncounter(world.campaignId), sheet, { myTurn: true }));

await test("Spiritual Weapon strikes an enemy far from its caster, then moves 20 feet a turn and no more", async () => {
  const [near, next, far] = await stage(3, [[9, 1], [13, 1], [18, 1]]);
  world.patch(isabel.id, floating(9));
  const first = await kit.swing(isabel.id, near.id, [15, 5], { weapon: "Spiritual Weapon" });
  assert.ok(first.ok, first.error);
  assert.ok(first.damage, "the strike hit nobody");
  assert.ok(beside(spot(), 9, 1), JSON.stringify(spot()));
  kit.giveTurn(isabel.id);
  const jump = await kit.attack(isabel.id, far.id, { weapon: "Spiritual Weapon" });
  assert.equal(jump.ok, false);
  assert.match(jump.error, /moves 20 ft a turn/);
  assert.equal(world.encounter().turnBudget?.bonusUsed ?? false, false, "a refused strike cost the bonus action");
  const second = await kit.swing(isabel.id, next.id, [15, 5], { weapon: "Spiritual Weapon" });
  assert.ok(second.ok, second.error);
  assert.ok(beside(spot(), 13, 1));
  assert.equal(world.encounter().turnBudget.bonusUsed, true);
  assert.equal(world.encounter().turnBudget.actionUsed, false);
});

await test("A Spiritual Weapon does not appear past 60 feet, and cover beside its caster does not count", async () => {
  const [far] = await stage(1, [[17, 1]]);
  world.patch(isabel.id, floating(9));
  const refused = await kit.attack(isabel.id, far.id, { weapon: "Spiritual Weapon" });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /within 60 ft/);
  kit.place(far.id, 6, 1);
  kit.openField([[3, 0, "#"], [3, 1, "#"], [3, 2, "#"]]);
  const walled = await kit.attack(isabel.id, far.id, { weapon: "Spiritual Weapon" });
  assert.equal(walled.ok, false);
  assert.match(walled.error, /wall/i);
});

await test("The strike is a card while the weapon floats, in the fan of a hand already arranged, and shut once it has struck", async () => {
  const [near] = await stage(1, [[9, 1]]);
  world.patch(isabel.id, floating(9));
  const cards = handOf(world.sheet(isabel.id));
  const card = cards.find((entry) => entry.id === "granted:spiritual weapon");
  assert.ok(card, "no card");
  assert.equal(card.disabled, null);
  assert.equal(card.cost, "bonus");
  assert.equal(card.damage, "1d8+5");
  const saved = { fan: cards.filter((entry) => entry !== card).slice(0, 9).map((entry) => entry.id), known: [] };
  assert.equal(arrangeHand(cards, saved).fan[0].id, card.id);
  await kit.swing(isabel.id, near.id, [15, 5], { weapon: "Spiritual Weapon" });
  assert.match(handOf(world.sheet(isabel.id)).find((entry) => entry.id === card.id).disabled, /bonus action/);
  world.patch(isabel.id, { conditions: [], conditionMeta: {} });
  assert.ok(!handOf(world.sheet(isabel.id)).some((entry) => entry.id === card.id));
});

await test("Sacred Flame, Fireball and Spirit Guardians are on their caster's line of the after-fight card", async () => {
  const [a, b] = await stage(2, [[4, 1], [4, 2]]);
  for (const enemy of [a, b]) kit.setEnemy(enemy.id, { stats: { saveMods: { str: -20, dex: -20, con: -20, int: -20, wis: -20, cha: -20 } } });
  const lost = () => [a, b].reduce((sum, enemy) => sum + 200 - world.enemies().find((entry) => entry.id === enemy.id).currentHp, 0);
  const dealt = () => creditedDamage(world.encounter().id)[isabel.id] ?? 0;
  const act = (words) => {
    const turn = mk.aiTurn();
    world.say("player", words, isabel);
    return turn;
  };
  const flame = await mk.ai(act("Sacred Flame on the first one."), "cast_at_enemy", { characterId: isabel.id, targetEnemyId: a.id, spell: "Sacred Flame" });
  assert.ok(!flame.error, flame.error);
  assert.ok(lost() > 0);
  assert.equal(dealt(), lost());
  kit.giveTurn(isabel.id);
  const ball = await mk.ai(act("Fireball on both."), "aoe_damage", { casterId: isabel.id, spell: "Fireball", enemyIds: [a.id, b.id], atX: 7, atY: 2 });
  assert.ok(!ball.error, ball.error);
  assert.equal(dealt(), lost());
  const before = dealt();
  world.patch(isabel.id, { conditions: ["spirit guardians"], conditionMeta: { "spirit guardians": { rounds: 90, spell: "Spirit Guardians", slotLevel: 3, source: isabel.id } } });
  mk.aiTurn();
  world.say("player", "I am done.", isabel);
  kit.endTurn(world.owner.id);
  kit.endTurn(world.sheet(bruce.id).userId);
  kit.handOnEnemies();
  assert.ok(lost() > before, "the guardians burned nobody");
  assert.equal(dealt(), lost());
  const encounterId = world.encounter().id;
  const total = dealt();
  await world.invoke("end_encounter", { outcome: "victory" });
  const summary = JSON.parse(getDatabase().prepare("SELECT summary_json FROM encounters WHERE id = ?").get(encounterId).summary_json);
  const line = (summary.summary ?? summary).fighters.find((entry) => entry.characterId === isabel.id);
  assert.equal(line.dealt, total);
});

const blank = { description: "", theme: "", maxPlayers: 1, startingLevel: 1, difficulty: "normal" };
const names = (campaignId) => party.getParty(campaignId).inventory.map((item) => item.name);
const vault = (campaignId) => party.getParty(campaignId).storage[0].inventory.map((item) => item.name);
const put = (campaignId, inventory, vaulted = []) =>
  party.updateParty(campaignId, (current) => ({ ...current, inventory, storage: [{ ...current.storage[0], inventory: vaulted }] }));

await test("A new party opens an empty vault and pack; the old heroes bring theirs, and each party's stays its own", () => {
  const owner = world.owner.id;
  put(world.campaignId, [{ name: "Rope", qty: 2 }], [{ name: "Sun Blade", qty: 1 }]);
  const fresh = campaigns.createCampaign(owner, { title: "Odyssey", ...blank });
  identity.startParty(fresh.id);
  party.seatInParty(fresh.id, { libraryCharacterId: "lib-torin", name: "Torin" });
  assert.deepEqual([names(fresh.id), vault(fresh.id)], [[], []]);
  put(fresh.id, [{ name: "Lyre", qty: 1 }], [{ name: "Cloak", qty: 1 }]);
  const third = campaigns.createCampaign(owner, { title: "Deicide 5", ...blank });
  identity.startParty(third.id);
  party.seatInParty(third.id, { libraryCharacterId: "lib-isabel", name: "Isabel" });
  assert.deepEqual([names(third.id), vault(third.id)], [["Rope"], ["Sun Blade"]]);
  const fourth = campaigns.createCampaign(owner, { title: "Odyssey 2", ...blank });
  identity.startParty(fourth.id);
  party.seatInParty(fourth.id, { libraryCharacterId: "lib-torin", name: "Torin" });
  assert.deepEqual([names(fourth.id), vault(fourth.id)], [["Lyre"], ["Cloak"]]);
  assert.deepEqual(vault(world.campaignId), ["Sun Blade"]);
});

await test("A world from build 45 is sorted once: the old party keeps the vault, the new one hands back the copied pack", async () => {
  const sheets = await import("../src/lib/db/sheets.ts");
  const { heroInput } = await import("./lib/enforce-world.mjs");
  const db = getDatabase();
  const owner = world.addUser().id;
  const made = ["Lanternhill", "Deicide", "Odyssey", "Empty lobby"].map((title) => campaigns.createCampaign(owner, { title, ...blank }));
  const seat = (campaign, name) => sheets.createSheet(campaign.id, owner, 1, heroInput({ name }));
  seat(made[0], "Swift");
  seat(made[1], "Swift");
  seat(made[2], "Torin");
  // As build 45 left it: one vault for the owner, the pack copied forward.
  const pack = [{ name: "Rope", qty: 2 }, { name: "Potion of Healing", qty: 4 }];
  const save = (id, state) => db.prepare("UPDATE campaigns SET party_json = ? WHERE id = ?").run(JSON.stringify(state), id);
  save(made[1].id, { inventory: pack, copper: 900 });
  save(made[2].id, { inventory: [...pack, { name: "Lyre", qty: 1 }], copper: 950 });
  save(made[3].id, { inventory: pack, copper: 900 });
  db.prepare("INSERT INTO party_vaults (user_id, vault_json) VALUES (?, ?)").run(owner, JSON.stringify({ inventory: [{ name: "Sun Blade", qty: 1 }], copper: 0 }));
  db.prepare("DELETE FROM campaign_parties WHERE campaign_id IN (SELECT id FROM campaigns WHERE owner_user_id = ?)").run(owner);
  db.prepare("DELETE FROM party_heroes WHERE owner_id = ?").run(owner);
  assert.deepEqual([names(made[2].id), vault(made[2].id), party.getParty(made[2].id).copper], [["Lyre"], [], 50]);
  assert.deepEqual([names(made[1].id), vault(made[1].id), party.getParty(made[1].id).copper], [["Rope", "Potion of Healing"], ["Sun Blade"], 900]);
  assert.deepEqual(vault(made[0].id), ["Sun Blade"]);
  assert.deepEqual([names(made[3].id), vault(made[3].id)], [[], []]);
  party.seatInParty(made[3].id, { libraryCharacterId: null, name: "Swift" });
  assert.deepEqual([names(made[3].id), vault(made[3].id)], [["Rope", "Potion of Healing"], ["Sun Blade"]]);
});

await test("A standard class joins as a companion in any world; another genre's own class does not", () => {
  const settings = { ...world.campaign().gameSettings, genre: "cyberpunk", companions: "full", maxCompanions: 4 };
  const cyber = { ...world.campaign(), gameSettings: settings };
  const add = (name, klass) => handleAddCompanion(cyber, JSON.stringify({ name, class: klass, gender: "Female", personality: "Dry and loyal.", kind: "party" }), world.sheets());
  const paladin = add("Vera", "paladin");
  assert.ok(!paladin.error, paladin.error);
  assert.match(String(add("Morn", "grave_knight").error), /does not belong/);
});

await test("A point or a direction you choose is not a choice of targets; creatures of your choice are", async () => {
  const { CHOOSES_TARGETS } = await import("../src/lib/battlemap/area-shape.ts");
  for (const area of ["to a point you choose within range", "in a direction you choose", "appears in a location you choose"]) assert.ok(!CHOOSES_TARGETS.test(area), area);
  for (const pick of ["Up to six creatures of your choice in a 40-foot cube", "Each creature you choose within 30 feet"]) assert.ok(CHOOSES_TARGETS.test(pick), pick);
});

await test("A rogue's sheet keeps expertise in thieves' tools; a fighter's does not", async () => {
  const skills = { ...TRAINED, skills: ["persuasion", "stealth"], expertise: ["persuasion", "thieves' tools"] };
  const torin = world.addHero({ name: "Torin", class: "rogue", level: 1, proficiencies: skills });
  assert.deepEqual(world.sheet(torin.id).proficiencies.expertise, ["persuasion", "thieves' tools"]);
  const other = world.addHero({ name: "Dag", class: "fighter", level: 1, proficiencies: skills });
  assert.deepEqual(world.sheet(other.id).proficiencies.expertise, ["persuasion"]);
});

world.close();
finish();
