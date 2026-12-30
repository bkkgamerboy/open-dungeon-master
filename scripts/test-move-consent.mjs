// Build 49: the party goes somewhere only when a player says so.
//
// Played for real (Odyssey of the Dragonlords, Dec 2026): a question to
// Volkan at the Mithral Forge was answered in a sentence, and the same turn
// had the party half a day into the mountains with harpies on them.
import assert from "node:assert/strict";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { call, fakeModel, reply } from "./lib/enforce-narrator.mjs";
import { MOVE_READER_PROMPT_START } from "./lib/claims-reader.mjs";

const { test, finish } = suite("test-move-consent");
const world = await openWorld({ gameSettings: { ttsEnabled: false } });
const { getCurrentLocation, insertKnownLocation } = await import("../src/lib/db/locations.ts");
const { insertEncounterTemplate } = await import("../src/lib/db/encounter-templates.ts");
const { getActiveEncounter } = await import("../src/lib/db/encounters.ts");
const { insertCampaignMessage } = await import("../src/lib/db/messages.ts");
const { allocateSeq } = await import("../src/lib/db/campaigns.ts");
const { fightPlace } = await import("../src/lib/dm/move-consent.ts");
const { heldMoveText, movesAllowed, moveReaderSystem, parseMoveVerdicts, renderMoveQuestion, toldMovePrompt, MOVE_READER_START } = await import(
  "../src/lib/dm/move-consent-logic.ts"
);
const { LEAD_NOTE_PREFIX } = await import("../src/lib/campaign-types.ts");

const FORGE = "An eight-sided hall under the falls. A pool of lava lights the middle, silver fires burn along the walls, and anvils stand in a ring. An elevator goes up on the east side. A stair runs south to a hidden dock.";
const PATH =
  "A ledge fifteen feet wide, cut into a mountain wall on your left. On your right the ground is simply gone: a gulf of white mist. Snow lies thin on the stone. Across the gulf, forty feet away, two shelves of rock are heaped with sticks and bones. The path runs on east and up.";
const BRIDGE = "A canyon choked with mist, crossed by three old stone bridges, two of them broken.";
const place = (name, text, connections) =>
  insertKnownLocation({ campaignId: world.campaignId, name, layoutDescription: text, connections, written: true });
place("The Mithral Forge", FORGE, ["The Path of the Dead"]);
place("The Path of the Dead", PATH, ["The Mithral Forge", "The Necropolis Bridge"]);
place("The Necropolis Bridge", BRIDGE, ["The Path of the Dead"]);
insertEncounterTemplate({
  campaignId: world.campaignId,
  name: "Song on the Path of the Dead",
  enemies: [{ monster: "harpy", count: 2 }],
  battlefield: "",
  map: { mapId: null, scene: "mountain", seed: null, theme: null, ambient: null, width: null, height: null },
  notes: "Harpies across the gulf.",
  extras: {},
  createdByUserId: world.owner.id,
});

const quiet = { visionClear: false };
const model = await fakeModel();
model.pointAt(world);
const torin = world.addHero({ name: "Torin", class: "fighter", level: 5 });
const userId = world.sheet(torin.id).userId;
const say = (line) => model.turn(world, line, torin.id, userId);
const atForge = () => world.invoke("move_party", { ...quiet, name: "The Mithral Forge" });
const here = () => getCurrentLocation(world.campaignId).name;
const dmSays = (content) =>
  insertCampaignMessage({ campaignId: world.campaignId, seq: allocateSeq(world.campaignId), authorType: "dm", content });

const ASK = "Ask Volkan about Xander and the Necropolis. And where a coin can be acquired";
const HARPIES =
  "Volkan gives Torin an old coin. The Path of the Dead is a narrow ledge cut into the mountain wall. A gulf of white mist drops away on your right, and across the gulf two shelves of rock are heaped with sticks and bones. Four harpies wheel above.";
const ANSWER = "Volkan sets down his hammer. 'Xander was the first of them,' he says, and digs an old coin out of a drawer. What do you ask next?";

await atForge();
dmSays("The Forge is lit. What next?\n- Ask Volkan about Xander.\n- Set out toward Telamok.");

await test("The Forge scene: a question to Volkan is answered at the Forge, with no journey and no harpies.", async () => {
  model.moves([["undeclared"]]);
  model.script([
    reply({
      text: HARPIES,
      calls: [
        call("move_party", { ...quiet, name: "The Path of the Dead" }),
        call("run_prepared_encounter", { name: "Song on the Path of the Dead" }),
      ],
    }),
    reply({ text: ANSWER }),
  ]);
  const dm = await say(ASK);
  assert.equal(here(), "The Mithral Forge", "the party was moved");
  assert.equal(getActiveEncounter(world.campaignId), null, "the harpies' fight started");
  assert.equal(dm.content.includes("harpies"), false, "the ambush reached the table");
  assert.ok(dm.content.includes("Xander was the first of them"));
  const results = model.results(model.requests[1]).slice(-2).map((entry) => entry.result);
  assert.equal(results[0].error, heldMoveText("The Mithral Forge", "The Path of the Dead"));
  assert.ok(results[1].error.startsWith("Not done"), JSON.stringify(results[1]));
  assert.equal(model.moveRequests.length, 1);
  const asked = model.moveRequests[0].messages[1].content;
  assert.ok(asked.includes(`LATEST Player (Torin): ${ASK}`), asked);
  assert.ok(asked.includes("Set out toward Telamok"), "the reader did not see what the DM offered");
});

await test("A DM that tries again, or starts the fight in its next reply, is refused without asking the reader twice.", async () => {
  model.moves([["undeclared"]]);
  model.script([
    reply({ calls: [call("move_party", { ...quiet, name: "The Path of the Dead" })] }),
    reply({ text: HARPIES, calls: [call("move_party", { ...quiet, name: "the path of the dead" })] }),
    reply({ calls: [call("start_encounter", { enemies: [{ monster: "harpy", count: 4 }] })] }),
    reply({ text: ANSWER }),
  ]);
  const dm = await say("What does the keeper look like?");
  assert.equal(here(), "The Mithral Forge");
  assert.equal(getActiveEncounter(world.campaignId), null);
  assert.equal(dm.content.includes("harpies"), false);
  assert.equal(model.moveRequests.length, 1, "the reader was asked again for the same place");
});

await test("A gift given before the held move still reaches the sheet.", async () => {
  model.moves([["undeclared"]]);
  model.script([
    reply({
      text: HARPIES,
      calls: [
        call("grant_item", { characterId: torin.id, name: "Burnished Dragonlord Coin", qty: 1 }),
        call("move_party", { ...quiet, name: "The Path of the Dead" }),
      ],
    }),
    reply({ text: ANSWER }),
  ]);
  await say("May I have a coin?");
  assert.equal(here(), "The Mithral Forge");
  assert.ok(JSON.stringify(world.sheet(torin.id)).includes("Burnished Dragonlord Coin"), "the coin was lost with the move");
});

await test("The next room told in prose alone, with no move made, is held back too.", async () => {
  model.moves([["undeclared"]]);
  model.script([reply({ text: HARPIES }), reply({ text: ANSWER })]);
  const dm = await say("Who was Xander?");
  assert.equal(model.moveRequests.length, 1);
  assert.ok(model.moveRequests[0].messages[0].content.includes('"stays"'));
  assert.equal(model.requests[1].messages.at(-1).content, toldMovePrompt("The Mithral Forge", "The Path of the Dead"));
  assert.equal(dm.content.includes("harpies"), false);
});

await test("A prepared fight waiting elsewhere does not start without the move.", async () => {
  assert.equal(fightPlace(world.campaignId, JSON.stringify({ name: "Song on the Path of the Dead" })), "The Path of the Dead");
  assert.equal(fightPlace(world.campaignId, JSON.stringify({ name: "Goblins at the ford" })), null);
  model.moves([["undeclared"]]);
  model.script([reply({ calls: [call("run_prepared_encounter", { name: "Song on the Path of the Dead" })] }), reply({ text: ANSWER })]);
  await say("Is the road safe?");
  assert.equal(getActiveEncounter(world.campaignId), null);
});

await test("An ordinary reply that stays put asks nobody.", async () => {
  model.moves([]);
  model.script([reply({ text: ANSWER })]);
  await say("Tell me more.");
  assert.equal(model.moveRequests.length, 0);
});

await test("A move the player chose runs as before, and one past it does not.", async () => {
  model.moves([["declared", "undeclared"]]);
  model.script([
    reply({
      calls: [
        call("move_party", { ...quiet, name: "The Path of the Dead" }),
        call("move_party", { ...quiet, name: "The Necropolis Bridge" }),
      ],
    }),
    reply({ text: "You climb to the ledge above the mist. What do you do?" }),
  ]);
  await say("We set out along the Path of the Dead.");
  assert.equal(here(), "The Path of the Dead");
  const results = model.results(model.requests[1]).slice(-2).map((entry) => entry.result);
  assert.equal(results[0].ok, true);
  assert.equal(results[1].error, heldMoveText("The Path of the Dead", "The Necropolis Bridge"));
});

await test("A party carried off by a fall or a trap is moved.", async () => {
  model.moves([["forced"]]);
  model.script([
    reply({ text: "The ledge gives way and drops you all into the canyon.", calls: [call("move_party", { ...quiet, name: "The Necropolis Bridge" })] }),
    reply({ text: "You land in the canyon. What do you do?" }),
  ]);
  await say("I look over the edge.");
  assert.equal(here(), "The Necropolis Bridge");
});

await test("A reader that answers nothing readable lets the move run.", async () => {
  model.moves([["maybe"]]);
  model.script([
    reply({ text: "You walk back to the forge.", calls: [call("move_party", { ...quiet, name: "The Mithral Forge" })] }),
    reply({ text: "You are back." }),
  ]);
  await say("Back to the forge.");
  assert.equal(here(), "The Mithral Forge");
});

await test("The lead's direction counts as the table's word; other system lines are left out.", async () => {
  insertCampaignMessage({ campaignId: world.campaignId, seq: allocateSeq(world.campaignId), authorType: "system", glyph: "note", content: `${LEAD_NOTE_PREFIX}Take the party to the bridge.` });
  model.moves([["declared"]]);
  model.script([reply({ calls: [call("move_party", { ...quiet, name: "The Necropolis Bridge" })] }), reply({ text: "The bridge." })]);
  await say("ok");
  assert.ok(model.moveRequests[0].messages[1].content.includes("LATEST The table's lead, directing the story: Take the party to the bridge."));
  assert.equal(here(), "The Necropolis Bridge");
});

await test("The pure parts.", () => {
  assert.equal(MOVE_READER_START, MOVE_READER_PROMPT_START);
  assert.ok(moveReaderSystem(true).startsWith(MOVE_READER_START));
  assert.equal(moveReaderSystem(true).includes('"stays"'), false);
  assert.equal(movesAllowed(["declared", "forced"]), 2);
  assert.equal(movesAllowed(["stays"]), 0);
  assert.deepEqual(parseMoveVerdicts('```json\n{"places":["declared"]}\n```', 1), ["declared"]);
  assert.equal(parseMoveVerdicts('{"places":["declared"]}', 2), null);
  assert.equal(parseMoveVerdicts("no", 1), null);
  const text = renderMoveQuestion({
    here: "A", places: ["B"], narration: "", called: true,
    lines: [{ by: "player", name: "X", text: "We head for B." }, { by: "dm", name: "", text: "Wolves!" }, { by: "player", name: "X", text: "We press on." }],
  });
  assert.ok(text.includes("\nPlayer (X): We head for B.") && text.includes("LATEST Player (X): We press on."), text);
});

model.close();
finish();
