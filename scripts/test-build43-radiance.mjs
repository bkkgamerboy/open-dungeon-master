// Build 43: Radiance of the Dawn is resolved whole by one use_resource call.
//
// Played for real (Deicide, Vorelion's arena, Dec 2026): Isabel, a 15th-level
// Light cleric, called Radiance of the Dawn on a ring of spectral gladiators.
// The use went through the generic path, which spent Channel Divinity and her
// action; the model then tried to deal the burst through aoe_damage as a
// spell she does not hold, and once more with the action already gone. Each
// was refused, so the use was gone and nobody was burned.
//
// The rule, from SRD 5.1 (Light Domain, Channel Divinity: Radiance of the
// Dawn): as an action, any magical darkness within 30 feet of the cleric is
// dispelled, and each hostile creature within 30 feet makes a CON save,
// taking 2d10 + the cleric level radiant on a failure and half on a success.
// A creature behind total cover is not affected.
//
// Also here: a turned undead stops being turned when it takes damage (SRD
// 5.1, Turn Undead), which the engine's note promised and never did.
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { combatKit, TRAINED } from "./lib/enforce-combat.mjs";
import { caster, closeTables } from "./lib/enforce-spell-kit.mjs";
import { onTurnOf } from "./lib/enforce-spells.mjs";
import { board, zonesOf } from "./lib/enforce-zones.mjs";

const { test, finish } = suite("test-build43-radiance");

const world = await openWorld({ campaign: { maxPlayers: 30 } });
const kit = await combatKit(world);
const { channelOptionCastProblem } = await import("../src/lib/dm/option-costs.ts");

const klass = (classId, ...names) => names.map((name) => ({ name, source: "class", classId }));
const LIGHT = klass("cleric", "Channel Divinity (2/rest)", "Channel Divinity: Radiance of the Dawn", "Destroy Undead (CR 3)");

// Spell DC 18: Wis 20 and proficiency +5 at 15th level.
const isabel = world.addHero({
  name: "Isabel", class: "cleric", subclass: "Light Domain", level: 15, abilities: { wis: 20 }, maxHp: 104,
  proficiencies: TRAINED, features: LIGHT,
  spellcasting: { ability: "wis", slots: { 1: { max: 4, used: 0 } }, prepared: ["Fireball"], known: [], cantrips: [] },
});
const bruce = world.addHero({ name: "Bruce", class: "fighter", level: 15, maxHp: 163, proficiencies: TRAINED });

const used = () => world.sheet(isabel.id).resources.channel_divinity.used;
const hp = (id) => kit.enemy(id).currentHp;
const rest = () => world.patch(isabel.id, { resources: { ...world.sheet(isabel.id).resources, channel_divinity: { max: 2, used: 0 } } });
const radiance = () => world.invoke("use_resource", { characterId: isabel.id, resource: "Channel Divinity", variant: "radiance of the dawn" });

await test("One call is the whole feature: one use and the action, a CON save each, 2d10 + 15 radiant on a failure and half on a success", async () => {
  await kit.fight(3);
  const [near, edge, far] = world.enemies();
  kit.place(isabel.id, 2, 2);
  kit.place(bruce.id, 3, 2);
  kit.place(near.id, 4, 2); // 10 ft
  kit.place(edge.id, 8, 2); // 30 ft
  kit.place(far.id, 12, 2); // 50 ft
  kit.giveTurn(isabel.id);
  const start = { near: hp(near.id), edge: hp(edge.id), far: hp(far.id), bruce: world.sheet(bruce.id).currentHp };
  world.clearDice();
  // 2d10 = 5 + 5, so 25 radiant; then the saves in order: 1 fails, 20 saves.
  world.dice(5, 5, 1, 20);
  const out = await radiance();
  assert.equal(world.clearDice(), 0, "every queued die was used");
  assert.equal(out.ok, true, out.error);
  const result = out.result;
  assert.equal(used(), 1, "one use spent");
  assert.equal(hp(near.id), start.near - 25, "the failed save takes the full 25");
  assert.equal(hp(edge.id), start.edge - 12, "the save at 30 feet takes half, 12");
  assert.equal(hp(far.id), start.far, "50 feet away is out of reach");
  assert.equal(world.sheet(bruce.id).currentHp, start.bruce, "an ally beside her is not hostile");
  assert.equal(result.radianceOfTheDawn.length, 2);
  assert.match(result.radianceOfTheDawn[0], /fails \(CON \d+ vs DC 18\) and takes 25 radiant/);
  assert.match(result.radianceOfTheDawn[1], /saves \(CON \d+ vs DC 18\) and takes 12 radiant/);
  assert.match(result.damage, /2d10\+15 radiant, half on a CON save \(DC 18\)/);
  assert.match(result.note, /do not call aoe_damage/);

  // The action is gone: a second burst this turn is refused and costs nothing.
  const again = await radiance();
  assert.equal(again.ok === true && !again.result?.error, false, "a second action was allowed");
  assert.match(String(again.error ?? again.result?.error), /already used their action/);
  assert.equal(used(), 1, "the refused second burst spent nothing");
  await kit.endFight();
});

await test("Named in the resource itself with no variant, it still resolves whole", async () => {
  rest();
  await kit.fight(1);
  const [goblin] = world.enemies();
  kit.place(isabel.id, 2, 2);
  kit.place(goblin.id, 4, 2);
  kit.giveTurn(isabel.id);
  const before = hp(goblin.id);
  world.clearDice();
  world.dice(5, 5, 1);
  const out = await world.invoke("use_resource", { characterId: isabel.id, resource: "Channel Divinity: Radiance of the Dawn" });
  assert.equal(world.clearDice(), 0);
  assert.equal(out.ok, true, out.error);
  assert.equal(used(), 1);
  assert.equal(hp(goblin.id), before - 25, "the generic path spent the use and burned nobody");
  await kit.endFight();
});

await test("A creature behind total cover is not affected; one in the open is", async () => {
  rest();
  await kit.fight(2);
  const [hidden, open] = world.enemies();
  kit.openField([[5, 1, "#"], [5, 2, "#"], [5, 3, "#"]]);
  kit.place(isabel.id, 3, 2);
  kit.place(bruce.id, 0, 8);
  kit.place(hidden.id, 7, 2); // 20 ft, behind the wall
  kit.place(open.id, 3, 5); // 15 ft, clear
  kit.giveTurn(isabel.id);
  const before = { hidden: hp(hidden.id), open: hp(open.id) };
  world.clearDice();
  world.dice(5, 5, 1);
  const out = await radiance();
  assert.equal(world.clearDice(), 0);
  assert.equal(out.ok, true, out.error);
  assert.equal(hp(hidden.id), before.hidden, "the wall is total cover");
  assert.equal(hp(open.id), before.open - 25);
  await kit.endFight();
});

await test("Nobody hostile in reach: refused before anything is spent", async () => {
  rest();
  await kit.fight(1);
  const [goblin] = world.enemies();
  kit.place(isabel.id, 2, 2);
  kit.place(goblin.id, 14, 2);
  kit.giveTurn(isabel.id);
  const out = await radiance();
  assert.match(String(out.error ?? out.result?.error), /No hostile creature is within 30 feet/);
  assert.equal(used(), 0);
  await kit.endFight();
});

await test("A cleric of another domain has no Radiance of the Dawn: refused, nothing spent", async () => {
  const life = world.addHero({
    name: "Brother Tuck", class: "cleric", subclass: "Life Domain", level: 5, abilities: { wis: 16 },
    features: klass("cleric", "Channel Divinity (1/rest)", "Channel Divinity: Preserve Life"),
    spellcasting: { ability: "wis", slots: { 1: { max: 4, used: 0 } }, prepared: [], known: [], cantrips: [] },
  });
  await kit.fight(1);
  const [goblin] = world.enemies();
  kit.place(life.id, 2, 2);
  kit.place(goblin.id, 4, 2);
  kit.giveTurn(life.id);
  const before = hp(goblin.id);
  const out = await world.invoke("use_resource", { characterId: life.id, resource: "Channel Divinity", variant: "radiance of the dawn" });
  assert.match(String(out.error ?? out.result?.error), /does not have Radiance of the Dawn/);
  assert.equal(world.sheet(life.id).resources.channel_divinity.used, 0);
  assert.equal(hp(goblin.id), before);
  await kit.endFight();
});

await test("Named as a spell, it is sent back to use_resource with nothing spent", async () => {
  rest();
  assert.match(channelOptionCastProblem("Radiance of the Dawn", "Isabel"), /Radiance of the Dawn is Isabel's Channel Divinity, not a spell/);
  assert.equal(channelOptionCastProblem("Fireball", "Isabel"), null);
  await kit.fight(1);
  const [goblin] = world.enemies();
  kit.place(isabel.id, 2, 2);
  kit.place(goblin.id, 4, 2);
  kit.giveTurn(isabel.id);
  const before = hp(goblin.id);
  const area = await world.invoke("aoe_damage", {
    casterId: isabel.id, spell: "Radiance of the Dawn", saveAbility: "con", dc: 18, damage: "2d10+15", type: "radiant", enemyIds: [goblin.id],
  });
  assert.match(String(area.error ?? area.result?.error), /not a spell\. Call use_resource alone with resource "Channel Divinity" and variant "radiance of the dawn"/);
  const slot = await world.invoke("use_spell_slot", { characterId: isabel.id, spell: "Radiance of the Dawn", level: 1 });
  assert.match(String(slot.error ?? slot.result?.error), /Channel Divinity, not a spell/);
  assert.equal(used(), 0);
  assert.equal(hp(goblin.id), before);
  // The redirect is followed: the one call does it all.
  world.clearDice();
  world.dice(5, 5, 1);
  const out = await radiance();
  assert.equal(world.clearDice(), 0);
  assert.equal(out.ok, true, out.error);
  assert.equal(hp(goblin.id), before - 25);
  await kit.endFight();
});

await test("Turn Undead: a turned undead that takes damage is no longer turned", async () => {
  rest();
  await kit.fight(2);
  const [ghost, other] = world.enemies();
  kit.setEnemy(ghost.id, { stats: { type: "undead", cr: 5 } });
  kit.setEnemy(other.id, { stats: { type: "undead", cr: 5 } });
  kit.place(isabel.id, 2, 2);
  kit.place(ghost.id, 4, 2);
  kit.place(other.id, 2, 8); // 30 ft: turned, then walked out of the burst
  kit.giveTurn(isabel.id);
  world.clearDice();
  world.dice(1, 1);
  const turn = await world.invoke("use_resource", { characterId: isabel.id, resource: "Channel Divinity", variant: "turn undead" });
  assert.equal(world.clearDice(), 0);
  assert.equal(turn.ok, true, turn.error);
  assert.ok(kit.enemy(ghost.id).conditions.includes("turned"));
  assert.ok(kit.enemy(other.id).conditions.includes("turned"));
  kit.place(other.id, 2, 10);
  kit.giveTurn(isabel.id);
  world.dice(5, 5, 1);
  const burst = await radiance();
  assert.equal(world.clearDice(), 0);
  assert.equal(burst.ok, true, burst.error);
  assert.ok(!kit.enemy(ghost.id).conditions.includes("turned"), "the radiant damage ends the turning");
  assert.ok(kit.enemy(other.id).conditions.includes("turned"), "the undead it did not reach stays turned");
  await kit.endFight();
});

await test("Magical darkness within 30 feet is dispelled, and its caster stops concentrating on it", async () => {
  const cleric = caster("cleric", "wis", [], [], 9, { subclass: "Light Domain", features: klass("cleric", "Channel Divinity (2/rest)", "Channel Divinity: Radiance of the Dawn") });
  const { world: table, sheets: [sorcerer, light], enemies: [dummy] } = await board(
    [caster("sorcerer", "cha", ["Darkness"]), cleric],
    { 0: { x: 2, y: 8 }, 1: { x: 4, y: 4 }, e0: { x: 6, y: 4 } },
  );
  const dark = await table.invoke("use_spell_slot", { characterId: sorcerer.id, spell: "Darkness", level: 2, atX: 9, atY: 4 });
  assert.equal(dark.ok, true, dark.error);
  assert.ok(zonesOf(table).some((zone) => zone.spell === "Darkness"));
  const before = table.enemies().find((entry) => entry.id === dummy.id).currentHp;
  table.clearDice();
  table.dice(5, 5, 1);
  const out = await onTurnOf(table, light.id, () =>
    table.invoke("use_resource", { characterId: light.id, resource: "Channel Divinity", variant: "radiance of the dawn" }),
  );
  table.clearDice();
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.result.darknessDispelled, ["Darkness"]);
  assert.ok(!zonesOf(table).some((zone) => zone.spell === "Darkness"), "the darkness is gone from the board");
  assert.equal(table.sheet(sorcerer.id).concentratingOn ?? null, null);
  assert.equal(table.enemies().find((entry) => entry.id === dummy.id).currentHp, before - 19, "2d10 + 9 radiant: 5 + 5 + 9");
});

closeTables();
finish();
