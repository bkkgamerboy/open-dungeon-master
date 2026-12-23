// Build 47, asked for on 23 Dec 2026:
//   - the Adjust screen changes expertise and tool proficiencies, and a lock
//     picked afterwards uses them;
//   - a spell scroll is never armor, whatever spell is on it;
//   - an inspiration die given earlier in the same DM reply rides the roll;
//   - every XP award is told to the table in the chat.
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { TRAINED } from "./lib/enforce-combat.mjs";

const { test, finish } = suite("test-build47");
const world = await openWorld();
const { expertiseChoices, toolsToAdd, withoutTool } = await import("../src/app/campaigns/[campaignId]/lead-edit-training.ts");
const { fullPatchSheetSchema } = await import("../src/lib/schemas/sheet.ts");
const { toolProficiencyBonus } = await import("../src/lib/dm/roll-riders.ts");
const { matchArmor, armorOfRow, wearsUntrainedArmor } = await import("../src/lib/srd/armor.ts");
const { casterStateProblem } = await import("../src/lib/dm/cast-rules.ts");
const { xpNote } = await import("../src/lib/dm/xp-note.ts");
const { handleRequestRoll } = await import("../src/lib/dm/invoke-roll.ts");
const { listSheets } = await import("../src/lib/db/sheets.ts");
const { getCampaignById } = await import("../src/lib/db/campaigns.ts");
const { getDatabase } = await import("../src/lib/db/core.ts");

const torin = world.addHero({
  name: "Torin", class: "rogue", level: 2,
  proficiencies: {
    ...TRAINED,
    skills: ["acrobatics", "deception", "investigation", "perception", "persuasion", "stealth"],
    expertise: ["persuasion", "investigation"],
    tools: ["thieves' tools", "three-dragon ante set"],
  },
});
const rogue = [{ id: "rogue", level: 2 }];

await test("Investigation can be swapped for thieves' tools, and the lock roll doubles", async () => {
  const before = world.sheet(torin.id);
  assert.equal(toolProficiencyBonus(before, "thieves' tools", 2).bonus, 2);
  const choices = expertiseChoices(before.proficiencies, rogue, before.proficiencies.expertise);
  assert.equal(choices.slots, 2);
  assert.ok(choices.options.includes("thieves' tools"));
  const next = { ...before.proficiencies, expertise: ["persuasion", "thieves' tools"], tools: [...before.proficiencies.tools, "disguise kit"] };
  world.patch(torin.id, fullPatchSheetSchema.parse({ proficiencies: next }));
  const after = world.sheet(torin.id);
  assert.deepEqual(after.proficiencies.expertise, ["persuasion", "thieves' tools"]);
  assert.ok(after.proficiencies.tools.includes("disguise kit"));
  assert.deepEqual(after.proficiencies.skills, before.proficiencies.skills);
  assert.equal(toolProficiencyBonus(after, "thieves' tools", 2).bonus, 4);
});

await test("Who may pick what: tools are a rogue's, levels add picks, a lost tool takes its expertise", async () => {
  const held = world.sheet(torin.id).proficiencies;
  assert.ok(!expertiseChoices({ ...held, expertise: [] }, [{ id: "bard", level: 3 }], []).options.includes("thieves' tools"));
  assert.equal(expertiseChoices(held, [{ id: "rogue", level: 6 }], held.expertise).slots, 4);
  assert.equal(expertiseChoices({ ...held, expertise: [] }, [{ id: "wizard", level: 5 }], []).slots, 0);
  assert.deepEqual(withoutTool(held, "thieves' tools").expertise, ["persuasion"]);
  assert.ok(!toolsToAdd(held.tools).includes("disguise kit"));
  assert.ok(toolsToAdd(held.tools).includes("forgery kit"));
});

await test("A scroll of Shield is not a shield, and a real one still is", async () => {
  for (const name of ["Spell Scroll (Shield)", "Spell Scroll: Shield", "Scroll of Shield", "Shield Scroll"]) {
    assert.equal(matchArmor(name), null, name);
    assert.equal(armorOfRow({ name, qty: 1, equipped: true }), null, name);
  }
  assert.equal(matchArmor("Shield, +1")?.category, "shield");
  assert.equal(matchArmor("Studded Leather")?.name, "Studded Leather");
  const pack = [{ name: "Spell Scroll (Shield)", qty: 1, equipped: true }];
  assert.ok(!wearsUntrainedArmor({ equipment: pack, proficiencies: { armor: [] } }));
  const gandar = world.addHero({ name: "Gandar", class: "wizard", level: 2, proficiencies: { ...TRAINED, armor: [] }, equipment: pack });
  assert.equal(casterStateProblem(world.sheet(gandar.id)), null);
});

await test("Bardic Inspiration given earlier in the same reply is on the roll, and is spent", async () => {
  const lyse = world.addHero({ name: "Lyse", class: "bard", level: 2, proficiencies: TRAINED, abilities: { cha: 19 } });
  const sheets = listSheets(world.campaignId); // what the turn opened with
  await world.invoke("use_resource", { characterId: lyse.id, resource: "bardic_inspiration", targetCharacterId: torin.id });
  assert.ok(world.sheet(torin.id).conditions.includes("bardic inspiration (d6)"));
  const turn = { id: "", actor: "ai", rollIds: [], conversation: [], mutationCount: 0, encounterCount: 0 };
  const result = handleRequestRoll(
    getCampaignById(world.campaignId), turn,
    JSON.stringify({ characterId: torin.id, kind: "skill_check", skill: "sleight_of_hand", dc: 22, reason: "the keys" }),
    sheets, new Map(sheets.map((sheet) => [sheet.id, sheet])), new Set(), { toolCallId: "t1" },
  );
  assert.ok((result.conditionEffects ?? []).some((note) => /Bardic Inspiration die: \+1d6/.test(note)), JSON.stringify(result));
  assert.ok(!world.sheet(torin.id).conditions.includes("bardic inspiration (d6)"));
});

await test("An XP award is written in the chat", async () => {
  const xp = world.sheet(torin.id).xp;
  await world.invoke("award_xp", { characterIds: [torin.id], amount: 40, reason: "a clever plan" });
  assert.equal(world.sheet(torin.id).xp, xp + 40);
  const rows = getDatabase().prepare("SELECT * FROM campaign_messages").all();
  assert.ok(rows.some((row) => row.content.startsWith("Torin gains 40 XP.")), JSON.stringify(rows));
  const party = ["Torin", "Lyse", "Lyra"].map((name) => ({ name, xp: 620, level: 2 }));
  assert.equal(xpNote(party, 100), "Torin, Lyse and Lyra each gain 100 XP. 180 to go for level 3.");
  assert.equal(xpNote(party, 280), "Torin, Lyse and Lyra each gain 280 XP. That is enough for level 3.");
  assert.equal(xpNote([{ name: "Swift", xp: 355000, level: 20 }], 50), "Swift gains 50 XP.");
});

world.close();
finish();
