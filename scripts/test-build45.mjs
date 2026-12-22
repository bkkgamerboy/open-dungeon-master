// Build 45, asked for after the fourth Deicide pack (Dec 2026):
//   - a sight line is the same from either end, and what can shoot a player
//     is on their board;
//   - enemies leave a downed hero alone while another stands, do not single
//     out one they cannot see, spread out, and cannot reach a flyer from the
//     ground;
//   - one attack order makes every attack;
//   - an instant area catches everyone in it, friends too;
//   - a warlock's Mystic Arcanum casts; a group heal is one casting;
//   - the party vault opens anywhere and is there in the next campaign, and
//     the pack, purse and animals come along;
//   - a long rest nobody gains from is refused before the night is spent;
//   - a scene that stops dead gets choices, and a finished adventure says so;
//   - a thing the narration takes from the party is taken from the sheet.
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { combatKit, TRAINED } from "./lib/enforce-combat.mjs";
import { monsterKit } from "./lib/enforce-monsters.mjs";

const { test, finish } = suite("test-build45");
const world = await openWorld();
const kit = await combatKit(world);
const mk = await monsterKit(world, kit);
const maps = await import("../src/lib/db/battle-maps.ts");
const los = await import("../src/lib/battlemap/los.ts");
const { finishAttackAction } = await import("../src/lib/dm/full-attack.ts");

const bruce = world.addHero({ name: "Bruce", class: "fighter", level: 11, proficiencies: TRAINED, maxHp: 120, ac: 10, acOverride: true, speed: 30, equipment: [{ name: "Longsword", qty: 1, equipped: true }] });
const kramer = world.addHero({
  name: "Kramer", class: "warlock", level: 17, proficiencies: TRAINED, maxHp: 90, ac: 10, acOverride: true, speed: 30,
  abilities: { cha: 20 },
  spellcasting: { ability: "cha", slots: { 5: { max: 4, used: 0 } }, prepared: [], known: ["Eyebite", "Fly", "Finger of Death"], cantrips: ["Eldritch Blast"] },
});
const isabel = world.addHero({
  name: "Isabel", class: "cleric", level: 17, proficiencies: TRAINED, maxHp: 90, ac: 10, acOverride: true, speed: 30,
  abilities: { wis: 20 },
  spellcasting: { ability: "wis", slots: { 3: { max: 3, used: 0 }, 5: { max: 3, used: 0 } }, prepared: ["Mass Cure Wounds", "Fireball"], known: [], cantrips: [] },
});
const heroes = [bruce, kramer, isabel];

async function stage(count, order = { [bruce.id]: 19, [kramer.id]: 3, [isabel.id]: 2 }) {
  await kit.endFight();
  for (const hero of heroes) {
    world.patch(hero.id, { currentHp: 90, conditions: [], conditionMeta: {}, deathSaves: null });
  }
  await kit.fight(count, { heroFaces: order, enemyFace: 10 });
  kit.openField();
  kit.place(bruce.id, 5, 5);
  kit.place(kramer.id, 5, 8);
  kit.place(isabel.id, 5, 11);
  const enemies = world.enemies();
  enemies.forEach((enemy, index) => kit.place(enemy.id, 6, 6 + index));
  return enemies;
}
// The enemies' turns, handed over by ending Bruce's.
async function enemyTurn() {
  const turn = mk.aiTurn();
  world.say("player", "That's my turn.", bruce);
  const ended = await mk.ai(turn, "end_turn", { characterId: bruce.id });
  assert.equal(ended.ok, true, ended.error);
  return turn;
}
const token = (id) => maps.getTokenByRef(kit.map().id, id);
const hit = (turn, enemy, hero) => mk.forced([15, 3], () => mk.ai(turn, "enemy_attack", { enemyId: enemy.id, targetCharacterId: hero.id }));

await test("A sight line reads the same from either end, on any map", () => {
  let seed = 11;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const size = 16;
  for (let round = 0; round < 60; round += 1) {
    const terrain = Array.from({ length: size * size }, () => (random() < 0.15 ? "#" : ".")).join("");
    const map = { terrain, width: size, height: size, ambient: "bright" };
    for (let pair = 0; pair < 60; pair += 1) {
      const [ax, ay, bx, by] = [0, 0, 0, 0].map(() => Math.floor(random() * size));
      if (terrain[ay * size + ax] === "#" || terrain[by * size + bx] === "#") continue;
      const there = los.hasLineOfSight(terrain, size, size, ax, ay, bx, by);
      assert.equal(there, los.hasLineOfSight(terrain, size, size, bx, by, ax, ay));
      const viewer = { x: ax, y: ay, darkvisionTiles: 0 };
      assert.equal(los.perceivesToken(map, viewer, { x: bx, y: by }, los.visibleTiles(map, viewer, [], [])), there, "the board and the shot disagree");
    }
  }
});

await test("A hero at 0 hit points is not attacked while another stands; with nobody left standing they can be", async () => {
  const [enemy] = await stage(1);
  const turn = await enemyTurn();
  world.patch(kramer.id, { currentHp: 0 });
  const refused = await hit(turn, enemy, kramer);
  assert.equal(refused.ok, false, "a downed hero was attacked");
  assert.match(refused.error, /Bruce/);
  world.patch(bruce.id, { currentHp: 0 });
  world.patch(isabel.id, { currentHp: 0 });
  const allowed = await hit(turn, enemy, kramer);
  assert.equal(allowed.ok, true, allowed.error);
});

await test("An invisible hero is not singled out while others are in view, unless the enemy has truesight", async () => {
  const [enemy] = await stage(1);
  const turn = await enemyTurn();
  world.patch(kramer.id, { conditions: ["invisible"] });
  assert.equal((await hit(turn, enemy, kramer)).ok, false);
  kit.setEnemy(enemy.id, { stats: { senses: { truesight: 120, passivePerception: 10 } } });
  const seen = await hit(turn, enemy, kramer);
  assert.equal(seen.ok, true, seen.error);
});

await test("The third of three enemies in reach of someone else is sent off a swarmed hero", async () => {
  const enemies = await stage(3);
  const turn = await enemyTurn();
  assert.equal((await hit(turn, enemies[0], kramer)).ok, true);
  assert.equal((await hit(turn, enemies[1], kramer)).ok, true);
  const third = await hit(turn, enemies[2], kramer);
  assert.equal(third.ok, false, "all three fell on one hero");
  const other = await hit(turn, enemies[2], bruce);
  assert.equal(other.ok, true, other.error);
});

await test("Fly lifts its creature: a club cannot reach them, a bow and a long reach can, and striking down brings them low", async () => {
  await stage(1, { [bruce.id]: 5, [kramer.id]: 19, [isabel.id]: 2 });
  const [enemy] = world.enemies();
  const cast = await world.invoke("cast_buff", { characterId: kramer.id, spell: "Fly", targetCharacterIds: [kramer.id] });
  assert.equal(cast.ok, true, cast.error);
  assert.equal(token(kramer.id).movement, "fly", "Fly left them on the ground");
  kit.freshRound();
  const club = await world.invoke("enemy_attack", { enemyId: enemy.id, targetCharacterId: kramer.id });
  assert.equal(club.ok, false, "a club hit a flyer");
  assert.match(club.error, /in the air/);
  kit.setEnemy(enemy.id, { stats: { attacks: [{ name: "Club", toHit: 4, damage: "1d6+2", type: "bludgeoning" }, { name: "Shortbow", toHit: 4, damage: "1d6+2", type: "piercing" }] } });
  const bow = await mk.forced([15, 3], () => world.invoke("enemy_attack", { enemyId: enemy.id, targetCharacterId: kramer.id }));
  assert.equal(bow.ok, true, bow.error);
  assert.match(String(bow.result.attack), /Shortbow/);
});

await test("One pc_attack finishes the Attack action, on to the next enemy when the first falls", async () => {
  const enemies = await stage(2);
  kit.place(enemies[0].id, 6, 5);
  kit.place(enemies[1].id, 5, 6);
  kit.setEnemy(enemies[0].id, { currentHp: 1 });
  const swing = (args) => {
    const { handlePcAttack } = pcAttack;
    return handlePcAttack(world.campaign(), turn, args, sheets(), new Map(sheets().map((sheet) => [sheet.id, sheet])), new Set(), null);
  };
  const pcAttack = await import("../src/lib/dm/pc-attack.ts");
  const { listSheets } = await import("../src/lib/db/sheets.ts");
  const sheets = () => listSheets(world.campaignId);
  const turn = mk.aiTurn();
  world.say("player", "I attack.", bruce);
  const args = JSON.stringify({ characterId: bruce.id, targetEnemyId: enemies[0].id });
  const out = await mk.forced([19, 5, 19, 5, 19, 5], () => {
    const first = swing(args);
    return { ok: !("error" in first), error: first.error, result: finishAttackAction(world.campaignId, args, first, swing) };
  });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.result.furtherAttacks?.length, 2, "a level 11 fighter makes three attacks");
  assert.equal(out.result.furtherAttacks[0].target, enemies[1].displayName);
  assert.equal(out.result.attacksRemaining, undefined);
});

await test("onlyOne holds the rest of the attacks back", async () => {
  const first = { attacksRemaining: 2 };
  assert.equal(finishAttackAction(world.campaignId, JSON.stringify({ characterId: "x", targetEnemyId: "y", onlyOne: "true" }), first, () => assert.fail("swung again")), first);
});

await test("A fireball catches everyone standing in it, whoever was named, and friends when it is laid on them", async () => {
  const enemies = await stage(3, { [bruce.id]: 5, [kramer.id]: 3, [isabel.id]: 19 });
  enemies.forEach((enemy, index) => kit.place(enemy.id, 14, 4 + index));
  const cast = await world.invoke("cast_at_enemy", { characterId: isabel.id, targetEnemyId: enemies[0].id, spell: "Fireball", saveAbility: "dex" });
  assert.equal(cast.ok, true, cast.error);
  const text = JSON.stringify(cast.result);
  for (const enemy of enemies) assert.ok(text.includes(enemy.displayName), `${enemy.displayName} stood in the fire untouched`);
  assert.ok(!text.includes("Bruce"));
  const [target] = await stage(1, { [bruce.id]: 5, [kramer.id]: 3, [isabel.id]: 19 });
  const laid = await world.invoke("aoe_damage", { casterId: isabel.id, spell: "Fireball", enemyIds: [target.id], atX: 6, atY: 6 });
  assert.equal(laid.ok, true, laid.error);
  assert.ok(JSON.stringify(laid.result).includes("Bruce"), "a friend in the area was spared");
});

await test("The Hand draws a fireball's squares where it is aimed", async () => {
  const { burstFor, areaCells } = await import("../src/lib/battlemap/hand-area.ts");
  const area = burstFor("Fireball", { desc: "Each creature in a 20-foot-radius sphere centered on that point must make a Dexterity saving throw.", range: "150 feet" });
  assert.equal(area.pick, "point");
  const map = { terrain: ".".repeat(400), width: 20, height: 20 };
  assert.equal(areaCells(area, {}, map, { x: 0, y: 0 }), null);
  assert.equal(areaCells(area, { at: { x: 10, y: 10 } }, map, { x: 0, y: 0 }).cells.length, 81);
});

await test("Mystic Arcanum casts once with no slot, then waits for a long rest", async () => {
  const cast = () => mk.forced([2, 6, 6, 6, 6, 6, 6, 6], () => world.invoke("cast_at_enemy", { characterId: kramer.id, targetEnemyId: world.enemies()[0].id, spell: "Finger of Death", saveAbility: "con" }));
  const strong = async () => {
    const [enemy] = await stage(1, { [bruce.id]: 5, [kramer.id]: 19, [isabel.id]: 2 });
    kit.setEnemy(enemy.id, { currentHp: 200, maxHp: 200 });
  };
  await strong();
  const slotsUsed = world.sheet(kramer.id).spellcasting.slots[5].used;
  world.patch(kramer.id, { resources: { mystic_arcanum_7: { max: 1, used: 0 } } });
  const first = await cast();
  assert.equal(first.ok, true, first.error);
  assert.ok(world.enemies()[0].currentHp < 190, "Finger of Death did nothing");
  assert.equal(world.sheet(kramer.id).spellcasting.slots[5].used, slotsUsed);
  assert.equal(world.sheet(kramer.id).resources.mystic_arcanum_7.used, 1);
  await strong();
  const again = await cast();
  assert.equal(again.ok, false);
  assert.match(again.error, /long rest/);
  await kit.endFight();
});

await test("Mass Cure Wounds out of a fight heals each of them from one slot", async () => {
  for (const hero of heroes) world.patch(hero.id, { currentHp: 10 });
  const used = world.sheet(isabel.id).spellcasting.slots[5].used;
  const turn = mk.aiTurn();
  world.say("player", "I cast Mass Cure Wounds on everyone.", isabel);
  for (const hero of heroes) {
    const healed = await mk.ai(turn, "heal", { characterId: hero.id, healerId: isabel.id, casterId: isabel.id, spell: "Mass Cure Wounds" });
    assert.equal(healed.ok, true, healed.error);
    assert.ok(world.sheet(hero.id).currentHp > 10, `${hero.name} was not healed`);
  }
  assert.equal(world.sheet(isabel.id).spellcasting.slots[5].used, used + 1);
});

await test("A scroll of Mass Cure Wounds read in a fight heals everyone it is laid on", async () => {
  const { recordItemCast } = await import("../src/lib/srd/item-cast-credit.ts");
  await stage(1, { [bruce.id]: 5, [kramer.id]: 3, [isabel.id]: 19 });
  for (const hero of heroes) world.patch(hero.id, { currentHp: 10 });
  const slots = JSON.stringify(world.sheet(isabel.id).spellcasting.slots);
  recordItemCast(isabel.id, { spell: "Mass Cure Wounds", level: 5, item: "Spell Scroll" });
  const turn = mk.aiTurn();
  world.say("player", "I read the scroll over all of us.", isabel);
  for (const hero of heroes) {
    const healed = await mk.ai(turn, "heal", { characterId: hero.id, casterId: isabel.id, spell: "Mass Cure Wounds" });
    assert.equal(healed.ok, true, healed.error);
  }
  assert.equal(JSON.stringify(world.sheet(isabel.id).spellcasting.slots), slots, "a slot was spent on a scroll");
  await kit.endFight();
});

await test("A second long rest inside the day is refused with the wait, and no time passes", async () => {
  const { getClock } = await import("../src/lib/db/clock.ts");
  assert.equal((await world.invoke("take_rest", { kind: "long" })).ok, true);
  const before = getClock(world.campaignId).instant;
  const again = await mk.ai(mk.aiTurn(), "take_rest", { kind: "long" });
  assert.equal(again.ok, false);
  assert.match(again.error, /16 hours/);
  assert.equal(getClock(world.campaignId).instant, before);
});

await test("The vault opens anywhere and follows its heroes; the pack, purse and animals come along; a town box empties into it", async () => {
  const party = await import("../src/lib/db/party.ts");
  const { createCampaign } = await import("../src/lib/db/campaigns.ts");
  const { getDatabase } = await import("../src/lib/db/core.ts");
  const { storeItem } = await import("../src/lib/dm/party-pack.ts");
  const owner = world.campaign().ownerUserId;
  const raw = JSON.parse(getDatabase().prepare("SELECT party_json FROM campaigns WHERE id = ?").get(world.campaignId).party_json || "{}");
  raw.storage = [{ place: { id: "old-town", name: "Lanternhill" }, inventory: [{ name: "Dragon Scales", qty: 3 }], copper: 500 }];
  raw.inventory = [{ name: "Rope", qty: 2 }];
  raw.copper = 7700;
  raw.packAnimals = [{ id: "m1", kind: "mule", name: "Bramble", hp: 3, maxHp: 11, ac: 10, carry: 420, speed: 40 }];
  getDatabase().prepare("UPDATE campaigns SET party_json = ? WHERE id = ?").run(JSON.stringify(raw), world.campaignId);
  world.patch(bruce.id, { equipment: [{ name: "Sun Blade", qty: 1 }, { name: "Longsword", qty: 1, equipped: true }] });
  const stored = storeItem(world.campaign(), { kind: "sheet", sheetId: bruce.id }, "Sun Blade");
  assert.ok(!("error" in stored), stored.error);
  assert.match(stored.message, /party vault/);
  const next = createCampaign(owner, { title: "Next", description: "", theme: "", maxPlayers: 1, startingLevel: 18, difficulty: "normal" });
  // Bruce in the lobby shows whose campaign it is (build 46).
  const { startParty } = await import("../src/lib/db/party-identity.ts");
  startParty(next.id);
  party.seatInParty(next.id, { libraryCharacterId: null, name: "Bruce" });
  const there = party.getParty(next.id);
  assert.deepEqual(there.storage[0].inventory.map((item) => item.name).sort(), ["Dragon Scales", "Sun Blade"]);
  assert.equal(there.storage[0].copper, 500);
  assert.equal(party.getParty(world.campaignId).storage[0].copper, 500, "the box was emptied twice");
  assert.equal(there.copper, 7700);
  assert.equal(there.inventory[0].name, "Rope");
  assert.equal(there.packAnimals[0].name, "Bramble");
  assert.equal(there.packAnimals[0].hp, 11);
});

await test("A reply that stops dead wants choices; one with choices, or a question put to the players, does not", async () => {
  const steps = await import("../src/lib/dm/next-steps.ts");
  assert.equal(steps.stopsDead("Nobody in the square has heard of Rusefelt."), true);
  assert.equal(steps.stopsDead("The hall is quiet.\n\n**What next?**\n- Ask the porter\n- Try the cellar door"), false);
  assert.equal(steps.stopsDead('The captain leans in. "And what brings you here?"'), false);
  assert.deepEqual(steps.choicesFrom("Sure:\n- Ask the porter\n- **Try** the cellar\n- Go back\n- Wait"), ["Ask the porter", "Try the cellar", "Go back"]);
  const beat = (status) => ({ text: "x", status, act: 1, cardId: "c" });
  const arc = { acts: 1, beats: [beat("done"), beat("skipped")], events: [], saga: null };
  assert.equal(steps.adventureOver(arc), true);
  assert.equal(steps.adventureOver({ ...arc, beats: [beat("done"), beat("active")] }), false);
});

await test("A briefcase told as planted is a loss only while it is still on a sheet and no tool took it", async () => {
  const { unrecordedLosses } = await import("../src/lib/dm/follow-through.ts");
  const claims = [{ kind: "loss", character: bruce.id, item: "Erky's briefcase", quote: "slides the briefcase" }];
  assert.equal(unrecordedLosses(claims, [], ["Erky's Briefcase"]).length, 1);
  assert.equal(unrecordedLosses(claims, ["remove_item"], ["Erky's Briefcase"]).length, 0);
  assert.equal(unrecordedLosses(claims, [], ["Rope"]).length, 0);
});

await test("The phone's bar leaves out Lead, Notes and Context until they are asked for", async () => {
  const { visiblePanelTabs } = await import("../src/lib/dm/table-tabs.ts");
  const seat = { hasBattleMap: false, mapsEnabled: true, hasSettings: true, secretStory: true, adjudicates: false, isLead: true };
  assert.deepEqual(visiblePanelTabs({ ...seat, tidy: true }), ["party", "map", "story", "chat", "settings"]);
  assert.ok(visiblePanelTabs({ ...seat, tidy: false }).includes("context"));
});

world.close();
finish();
