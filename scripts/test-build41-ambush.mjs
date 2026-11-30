// Build 41: a rogue can backstab.
//
// Played for real (Deicide, Nov 2026): Swift crept up alone to stab an
// enemy that had not noticed him, and it never worked. The party's ambush
// rolled every character's Stealth and kept the lowest, so the fighter who
// stayed back gave it away; and an ambush that did land left Swift in plain
// sight, so his first stab had no advantage and no Sneak Attack. Now the DM
// names who is creeping up (hiders): only they roll, and those the enemies
// do not see open the fight hidden, so their first attack has advantage and
// gives them away (the Hide action's own rule).
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { combatKit, d20Faces, TRAINED } from "./lib/enforce-combat.mjs";

const { test, finish } = suite("test-build41-ambush");

const world = await openWorld({ gameSettings: { dmMode: "ai" }, campaign: { startingLevel: 9 } });
const kit = await combatKit(world);
const { hidersAmong, ambushersHidden } = await import("../src/lib/dm/encounter-open.ts");
const { watchfulPassivePerception } = await import("../src/lib/bestiary/statblock.ts");
const { dispatchAdjudication } = await import("../src/lib/dm/invoke-dispatch.ts");
const { createDmTurn } = await import("../src/lib/db/dm-turns.ts");
const { listSheets } = await import("../src/lib/db/sheets.ts");
const { listRecentRolls } = await import("../src/lib/db/rolls.ts");
const { insertEncounterTemplate } = await import("../src/lib/db/encounter-templates.ts");
const { dmSystemText } = await import("../src/lib/dm/prompt.ts");
const { dice, clearDice } = await import("./lib/enforce-world.mjs");

const swift = world.addHero({
  class: "rogue",
  level: 9,
  name: "Swift Hand",
  abilities: { dex: 18 },
  proficiencies: { ...TRAINED, skills: ["stealth"], expertise: ["stealth"] },
  equipment: [{ name: "Shortsword", qty: 1 }],
});
world.addHero({ class: "cleric", level: 9, name: "Isabel" });
const bruce = world.addHero({ class: "fighter", level: 9, name: "Bruce Shield", abilities: { dex: 8 } });
world.addHero({ class: "warlock", level: 9, name: "Kramer" });
const HEROES = 4;

// The AI's own path, as the storyteller calls it.
const asAi = (name, args) => {
  const sheets = listSheets(world.campaignId);
  return dispatchAdjudication(name, JSON.stringify(args), {
    campaign: world.campaign(),
    turn: createDmTurn(world.campaignId, [], "ai"),
    sheets,
    sheetsById: new Map(sheets.map((sheet) => [sheet.id, sheet])),
    realDiceUserIds: new Set(),
  });
};
const hidden = (id) => world.sheet(id).conditions.some((entry) => entry.toLowerCase() === "hidden");
const stealthRolls = () => listRecentRolls(world.campaignId, 60).filter((roll) => /lying in wait/.test(roll.detail ?? ""));
const endFight = async () => {
  await world.invoke("end_encounter", { outcome: "truce" });
  for (const sheet of world.sheets()) {
    world.patch(sheet.id, { conditions: [], conditionMeta: {} });
  }
};

// Two goblins' initiative, then the hiders' Stealth, then each hero's
// initiative in roster order (Swift first, on a 20).
async function open(args, stealthFaces) {
  clearDice();
  const before = new Set(stealthRolls().map((roll) => roll.id));
  dice(1, 1, ...stealthFaces, 20, ...Array(HEROES - 1).fill(1));
  const out = await asAi("start_encounter", { enemies: [{ monster: "goblin", count: 2 }], ...args });
  const left = clearDice();
  assert.equal(out.error, undefined, JSON.stringify(out));
  return { out, left, stealth: stealthRolls().filter((roll) => !before.has(roll.id)) };
}

await test("Only the named hider rolls; unseen, he opens the fight hidden and the goblins are surprised", async () => {
  const { out, left, stealth } = await open({ ambush: "party", hiders: ["Swift"] }, [10]);
  try {
    assert.equal(left, 0, "a die queued for a Stealth roll nobody made");
    assert.equal(stealth.length, 1, "someone who stayed back rolled Stealth");
    assert.equal(stealth[0].characterId, swift.id);
    const goblins = world.enemies();
    assert.deepEqual([...world.encounter().surprisedIds].sort(), goblins.map((goblin) => goblin.id).sort());
    assert.ok(hidden(swift.id), "Swift opened in plain sight");
    assert.ok(!hidden(bruce.id), "Bruce, who stayed back, is hidden too");
    assert.match(String(out.ambush), /Lying in wait: Swift Hand \(Stealth \d+\); Isabel, Bruce Shield, Kramer stayed back and did not roll\./);
    assert.match(String(out.ambush), /Swift Hand opens the fight hidden: their first attack has advantage \(Sneak Attack for a rogue\)/);

    // The stab: two d20s, the higher kept, and it gives him away.
    assert.equal(kit.current().characterId, swift.id, "Swift is not first: the surprised goblins should be skipped");
    kit.openField();
    kit.place(swift.id, 5, 5);
    kit.place(goblins[0].id, 5, 6);
    dice(2, 3);
    const stab = await kit.attack(swift.id, goblins[0].id);
    assert.equal(clearDice(), 0);
    assert.equal(stab.ok, true, stab.error);
    assert.deepEqual(d20Faces(kit.lastRolls(1)[0]), [2, 3], "the first attack from hiding was not at advantage");
    assert.ok(!hidden(swift.id), "the stab did not give Swift away");
  } finally {
    await endFight();
  }
});

await test("With no hiders named the whole party rolls; one clumsy hider spoils the surprise but not the rogue's hiding", async () => {
  // Swift, Isabel, Bruce, Kramer: Bruce's 1 (Dex 8) is seen by everyone.
  const { stealth } = await open({ ambush: "party" }, [10, 15, 1, 15]);
  try {
    assert.equal(stealth.length, HEROES);
    assert.deepEqual(world.encounter().surprisedIds, [], "Bruce was seen, so no goblin is surprised");
    assert.ok(hidden(swift.id), "the goblins never saw Swift: he is still unseen");
    assert.ok(!hidden(bruce.id), "Bruce was seen and is hidden anyway");
  } finally {
    await endFight();
  }
});

await test("A hider the goblins spot opens in plain sight, and nobody is surprised", async () => {
  world.patch(swift.id, {
    abilities: { ...world.sheet(swift.id).abilities, dex: 10 },
    proficiencies: { ...world.sheet(swift.id).proficiencies, skills: [], expertise: [] },
  });
  try {
    const { stealth } = await open({ ambush: "party", hiders: ["Swift Hand"] }, [1]);
    const sharpest = Math.max(...world.enemies().map((goblin) => watchfulPassivePerception(goblin.stats)));
    assert.ok(stealth[0].total < sharpest, `a 1 (total ${stealth[0].total}) should not beat ${sharpest}`);
    assert.deepEqual(world.encounter().surprisedIds, []);
    assert.ok(!hidden(swift.id));
  } finally {
    world.patch(swift.id, {
      abilities: { ...world.sheet(swift.id).abilities, dex: 18 },
      proficiencies: { ...world.sheet(swift.id).proficiencies, skills: ["stealth"], expertise: ["stealth"] },
    });
    await endFight();
  }
});

await test("When the story has settled he was never seen, surprised enemies plus hiders opens him hidden with no roll", async () => {
  const { stealth } = await open({ surprised: "enemies", hiders: ["swift"] }, []);
  try {
    assert.equal(stealth.length, 0, "Stealth was rolled again");
    assert.equal(world.encounter().surprisedIds.length, 2);
    assert.ok(hidden(swift.id));
    assert.ok(!hidden(bruce.id));
  } finally {
    await endFight();
  }
});

await test("Hiders are ignored when the enemies are the ones lying in wait", async () => {
  clearDice();
  dice(1, 1, 20, 20, 20, 20, 20, 20, ...Array(HEROES).fill(1));
  const out = await asAi("start_encounter", { enemies: [{ monster: "goblin", count: 2 }], ambush: "enemies", hiders: ["Swift"] });
  clearDice();
  try {
    assert.equal(out.error, undefined, JSON.stringify(out));
    assert.ok(!hidden(swift.id), "an ambushed rogue opened hidden");
  } finally {
    await endFight();
  }
});

insertEncounterTemplate({
  campaignId: world.campaignId,
  name: "The Watch Post",
  enemies: [{ monster: "goblin", count: 2 }],
  battlefield: "A lantern-lit guard post.",
  map: { mapId: null, scene: null, seed: null, theme: null, ambient: null, width: null, height: null },
  notes: "Two goblins dice by a lantern.",
  extras: { placements: [], entry: null, hidden: [], overrides: [] },
  createdByUserId: world.owner.id,
});

await test("A prepared fight takes hiders too", async () => {
  clearDice();
  dice(1, 1, 10, 20, ...Array(HEROES - 1).fill(1));
  const before = new Set(stealthRolls().map((roll) => roll.id));
  const out = await asAi("run_prepared_encounter", { name: "The Watch Post", ambush: "party", hiders: ["Swift"] });
  clearDice();
  try {
    assert.equal(out.error, undefined, JSON.stringify(out));
    assert.equal(stealthRolls().filter((roll) => !before.has(roll.id)).length, 1);
    assert.ok(hidden(swift.id));
    assert.equal(world.encounter().surprisedIds.length, 2);
  } finally {
    await endFight();
  }
});

await test("Hider names: first names and ids match, strangers are reported", () => {
  const sheets = [
    { id: "a", name: "Swift Hand" },
    { id: "b", name: "Bruce Shield" },
  ];
  const found = hidersAmong(["swift", "b", "the dragon", "Swift Hand"], sheets);
  assert.deepEqual(found.sheets.map((sheet) => sheet.id), ["a", "b"]);
  assert.match(found.lines.join(" "), /"the dragon"/);
});

await test("Asleep enemies see nothing: with none awake every hider is unseen", () => {
  const stats = { senses: { passivePerception: 15 }, abilities: { wis: 10 }, skills: {} };
  const enemies = [
    { id: "x", status: "alive", stats },
    { id: "y", status: "alive", stats: { ...stats, senses: { passivePerception: 25 } } },
  ];
  const sharpOf = (id) => watchfulPassivePerception(enemies.find((enemy) => enemy.id === id).stats);
  const roll = new Map([["a", sharpOf("x")], ["b", sharpOf("x") - 1]]);
  assert.deepEqual(ambushersHidden(roll, enemies, []), [], "the keen one awake sees them both");
  assert.deepEqual(ambushersHidden(roll, enemies, ["y"]), ["a"], "the keen one asleep: a meets the other's watch");
  assert.deepEqual(ambushersHidden(roll, enemies, ["x", "y"]).sort(), ["a", "b"]);
  assert.deepEqual(ambushersHidden(new Map([["c", 0]]), enemies, ["x", "y"]), [], "a hider who could not hide is never unseen");
});

await test("The DM is told how to run a backstab", () => {
  const text = dmSystemText(false);
  for (const phrase of [
    "is the party's ambush, never a plain fight start",
    "with the characters actually creeping up in hiders",
    "the server opens unseen hiders hidden, with advantage on their first attack (Sneak Attack)",
    "pass surprised 'enemies' with them in hiders instead of rolling again",
    "Initiative is still rolled",
  ]) {
    assert.ok(text.includes(phrase), `the rules never say "${phrase}"`);
  }
});

finish();
