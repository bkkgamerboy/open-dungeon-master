// Build 42: a Cloak of Elvenkind hides its wearer from the watchers too.
//
// Played for real (Dec 2026): the cloak's advantage on Stealth rode every
// roll, but its other half never did. The text: Wisdom (Perception) checks
// made to perceive the wearer have disadvantage, which on a passive score is
// 5 off (SRD 5.1, Passive Checks). The Hide action and the party's ambush
// measured a cloaked rogue against the enemies' full passive Perception. Now
// both read it 5 lower against the wearer alone, and a Keen sense's
// advantage cancels the cloak's disadvantage.
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { combatKit, TRAINED } from "./lib/enforce-combat.mjs";
import { monsterKit } from "./lib/enforce-monsters.mjs";

const { test, finish } = suite("test-build42-elvenkind");

const world = await openWorld({ gameSettings: { dmMode: "ai" }, campaign: { startingLevel: 5 } });
const kit = await combatKit(world);
const mk = await monsterKit(world, kit);
const { hardToPerceiveBy, itemCheckRiders } = await import("../src/lib/srd/item-check-riders.ts");
const { watchfulPassivePerception } = await import("../src/lib/bestiary/statblock.ts");
const { ambushersHidden } = await import("../src/lib/dm/encounter-open.ts");
const { checkRidersSchema } = await import("../src/lib/homebrew/item-magic-schema.ts");
const { itemMechanicsOf } = await import("../src/lib/workshop/catalog-mechanics.ts");
const { listRecentRolls } = await import("../src/lib/db/rolls.ts");
const { dice, clearDice } = await import("./lib/enforce-world.mjs");

const CLOAK = { name: "Cloak of Elvenkind", qty: 1, equipped: true, attuned: true };

// Stealth +5 at level 5: Dex 14 and proficiency.
const swift = world.addHero({
  name: "Swift Hand", class: "rogue", level: 5, abilities: { dex: 14 },
  proficiencies: { ...TRAINED, skills: ["stealth"] }, maxHp: 60, ac: 12, acOverride: true,
});
const bruce = world.addHero({ name: "Bruce Shield", class: "fighter", level: 5, proficiencies: TRAINED, maxHp: 60 });
const heroes = [swift, bruce];

const PLAIN = { senses: { passivePerception: 13 }, abilities: { wis: 12 }, skills: {} };
const KEEN = { ...PLAIN, traits: ["Keen Hearing and Smell. The wolf has advantage on Wisdom (Perception) checks that rely on hearing or smell."] };

const hidden = (id) => world.sheet(id).conditions.some((entry) => entry.toLowerCase() === "hidden");
const resetHeroes = () => {
  for (const hero of heroes) {
    world.patch(hero.id, { currentHp: 60, conditions: [], conditionMeta: {}, deathSaves: null, equipment: [] });
  }
};

// ---- the rule ----

await test("A watcher's passive Perception is 5 lower against a cloaked hider; a Keen sense's advantage cancels it", () => {
  assert.equal(watchfulPassivePerception(PLAIN), 13);
  assert.equal(watchfulPassivePerception(PLAIN, { hardToPerceive: true }), 8);
  assert.equal(watchfulPassivePerception(KEEN), 18);
  assert.equal(watchfulPassivePerception(KEEN, { hardToPerceive: true }), 13);
});

await test("Only a worn, attuned cloak hides its wearer", () => {
  assert.equal(hardToPerceiveBy([CLOAK]), "Cloak of Elvenkind");
  assert.equal(hardToPerceiveBy([{ ...CLOAK, attuned: false }]), null, "an unattuned cloak hid its wearer");
  assert.equal(
    hardToPerceiveBy([{ ...CLOAK, equipped: false }, { name: "Leather", qty: 1, equipped: true }]),
    null,
    "a cloak in the pack hid its wearer",
  );
  assert.equal(hardToPerceiveBy([{ name: "Boots of Elvenkind", qty: 1, equipped: true }]), null, "the boots do not hide the wearer from sight");
  assert.equal(hardToPerceiveBy(undefined), null);
});

await test("A workshop copy keeps the rider: by its name when it never said, by its own flag when it did", () => {
  const advantageOnly = { checks: { advantage: ["stealth"] }, magic: { requiresAttunement: true } };
  assert.equal(hardToPerceiveBy([{ ...CLOAK, gear: advantageOnly }]), "Cloak of Elvenkind", "an older pack copy lost the rider");
  assert.equal(
    hardToPerceiveBy([{ ...CLOAK, name: "Shadowweave Mantle", gear: { ...advantageOnly, checks: { ...advantageOnly.checks, hardToPerceive: true } } }]),
    "Shadowweave Mantle",
  );
  assert.equal(hardToPerceiveBy([{ ...CLOAK, name: "Shadowweave Mantle", gear: advantageOnly }]), null);
  assert.equal(checkRidersSchema.parse({ advantage: ["stealth"], hardToPerceive: true }).hardToPerceive, true);
  const copied = itemMechanicsOf({ name: "Cloak of Elvenkind", source: "srd", kind: "magic_item", data: {} });
  assert.deepEqual(copied?.checks, { advantage: ["stealth"], hardToPerceive: true });
});

await test("The cloak still gives advantage on the wearer's own Stealth, and says what else it does", () => {
  const riders = itemCheckRiders([CLOAK], "stealth");
  assert.equal(riders.advantage, true);
  assert.match(riders.notes.join(" "), /Perception checks to perceive the wearer have disadvantage/);
});

await test("Ambush: a cloaked hider is unseen against a watch 5 lower; the others are measured as before", () => {
  const enemies = [{ id: "x", status: "alive", stats: PLAIN }];
  const totals = new Map([["cloaked", 9], ["plain", 9]]);
  assert.deepEqual(ambushersHidden(totals, enemies, [], ["cloaked"]), ["cloaked"]);
  assert.deepEqual(ambushersHidden(totals, enemies, []), []);
  const keen = [{ id: "w", status: "alive", stats: KEEN }];
  assert.deepEqual(ambushersHidden(new Map([["cloaked", 13]]), keen, [], ["cloaked"]), ["cloaked"], "the keen watcher kept its +5");
});

// ---- the Hide action ----

async function hideBehindWall(row) {
  await kit.endFight();
  resetHeroes();
  await kit.fight(1, { heroFaces: { [swift.id]: 19, [bruce.id]: 18 } });
  const [enemy] = world.enemies();
  mk.stage(enemy.id, row);
  kit.giveTurn(swift.id);
  const board = kit.map();
  kit.openField(Array.from({ length: board.width }, (_, x) => [x, 7, "#"]));
  kit.place(swift.id, 5, 5);
  kit.place(enemy.id, 5, 9);
  kit.place(bruce.id, 1, 1);
  return enemy;
}

const WOLF = {
  name: "Wolf", size: "Medium", type: "Beast", armor_class: 13, hit_points: 11, cr: 0.25, wisdom: 12, senses: "passive Perception 13",
  actions: [{ name: "Bite", desc: "Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 7 (2d4 + 2) piercing damage.", attack_bonus: 4, damage_dice: "2d4", damage_bonus: 2 }],
};
const KEEN_WOLF = {
  ...WOLF,
  special_abilities: [{ name: "Keen Hearing and Smell", desc: "The wolf has advantage on Wisdom (Perception) checks that rely on hearing or smell." }],
};

await test("Hide: without the cloak a 9 does not beat passive Perception 13", async () => {
  await hideBehindWall({ ...WOLF, name: "Grey Wolf" });
  const out = await mk.forced([4], () => world.invoke("take_action", { characterId: swift.id, action: "hide" }));
  assert.equal(out.ok, true, out.error);
  assert.equal(out.result.stealth, 9);
  assert.equal(out.result.vsPassivePerception, 13);
  assert.equal(out.result.hidden, false);
  assert.ok(!hidden(swift.id));
});

await test("Hide: in the cloak the same 9 meets a passive Perception of 8, and the result says why", async () => {
  await hideBehindWall({ ...WOLF, name: "Grey Wolf" });
  world.patch(swift.id, { equipment: [CLOAK] });
  const out = await mk.forced([4, 4], () => world.invoke("take_action", { characterId: swift.id, action: "hide" }));
  assert.equal(out.ok, true, out.error);
  assert.equal(out.unused, 0, "the cloak's advantage did not roll two d20s");
  assert.equal(out.result.stealth, 9);
  assert.equal(out.result.vsPassivePerception, 8);
  assert.equal(out.result.hidden, true);
  assert.ok(hidden(swift.id));
  assert.match((out.result.notes ?? []).join(" "), /Cloak of Elvenkind: the watchers' passive Perception against Swift Hand is 5 lower/);
});

await test("Hide: a Keen wolf looking for a cloaked hider watches with its plain 13", async () => {
  await hideBehindWall(KEEN_WOLF);
  world.patch(swift.id, { equipment: [CLOAK] });
  const out = await mk.forced([4, 4], () => world.invoke("take_action", { characterId: swift.id, action: "hide" }));
  assert.equal(out.ok, true, out.error);
  assert.equal(out.result.vsPassivePerception, 13);
  assert.equal(out.result.hidden, false);
});

// ---- the party's ambush ----

const stealthRolls = () => listRecentRolls(world.campaignId, 60).filter((roll) => /lying in wait/.test(roll.detail ?? ""));

// Two goblins' initiative, then the hider's Stealth, then each hero's
// initiative in roster order (Swift first, on a 20).
async function ambush(stealthFaces) {
  await kit.endFight();
  clearDice();
  const before = new Set(stealthRolls().map((roll) => roll.id));
  dice(1, 1, ...stealthFaces, 20, 1);
  const out = await world.invoke("start_encounter", { enemies: [{ monster: "goblin", count: 2 }], ambush: "party", hiders: ["Swift"] });
  const left = clearDice();
  assert.equal(out.error, undefined, JSON.stringify(out));
  return { out: out.result ?? out, left, stealth: stealthRolls().filter((roll) => !before.has(roll.id)) };
}

await test("Ambush: a cloaked rogue the goblins would have spotted creeps up unseen and they are surprised", async () => {
  resetHeroes();
  world.patch(swift.id, { equipment: [CLOAK] });
  const { out, left, stealth } = await ambush([1, 1]);
  assert.equal(left, 0, "a die queued for the ambush was never rolled");
  assert.equal(stealth.length, 1);
  const total = stealth[0].total;
  const goblins = world.enemies();
  const watch = Math.max(...goblins.map((goblin) => watchfulPassivePerception(goblin.stats)));
  assert.ok(total < watch && total >= watch - 5, `Stealth ${total} should fall between the cloaked watch ${watch - 5} and the plain ${watch}`);
  assert.deepEqual([...world.encounter().surprisedIds].sort(), goblins.map((goblin) => goblin.id).sort());
  assert.ok(hidden(swift.id), "the cloaked rogue opened in plain sight");
  assert.match(String(out.ambush ?? JSON.stringify(out)), /Swift Hand's Cloak of Elvenkind: the enemies' passive Perception against Swift Hand is 5 lower/);
});

await test("Ambush: the same roll without the cloak is spotted, and nobody is surprised", async () => {
  resetHeroes();
  const { left, stealth } = await ambush([1]);
  assert.equal(left, 0);
  assert.equal(stealth.length, 1);
  assert.deepEqual(world.encounter().surprisedIds, []);
  assert.ok(!hidden(swift.id));
  await kit.endFight();
});

finish();
