// Build 44: an NPC the party is talking to, or about, reaches the DM whole.
// Played for real (Deicide, Vorelion, Dec 2026): Swift saved Rusefelt in the
// arena and asked who wanted him dead. The pack writes Rusefelt as a rebel
// leader and Vinston Hill Church's friend; the DM had him say "I don't know"
// four times and call Vinston a name that merely "came to mind". The roster
// cut each NPC to 120 characters and kept the first twenty by name, and
// WORLD LORE picked notes by the player's words ("Is he a possible victim?
// Give me more details"), which named nobody. Here the same scene, cast and
// notes in a throwaway table: who is in the conversation, where they stand
// on the roster, what their line shows, which notes ride the turn, the rule
// the DM is given, and the social check's success wording.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-build44-"));
process.env.SQLITE_DB_PATH = path.join(dir, "test.sqlite");
process.env.DB_ENCRYPTION_KEY = randomBytes(32).toString("hex");

register("./lib/register-alias.mjs", import.meta.url);

// The embedder answers one vector for everything: meaning is flat, so only
// words decide, as on a phone whose embedder has not loaded.
globalThis.__odmEmbedderPromise = Promise.resolve((texts) =>
  Promise.resolve({ tolist: () => texts.map(() => new Array(384).fill(0.1)) }),
);

const {
  CONVERSATION_MAX,
  PARTNER_LORE_MAX,
  TRAIT_SHORT,
  conversationPartners,
  latestExchange,
  loreAboutPartners,
  orderRoster,
  rosterTrait,
} = await import("../src/lib/dm/conversation-logic.ts");
const { createUser } = await import("../src/lib/db/users.ts");
const { createCampaign, getCampaignById, setCampaignStatus, updateStorySettings, allocateSeq } = await import("../src/lib/db/campaigns.ts");
const { insertCampaignMessage, listRecentMessages } = await import("../src/lib/db/messages.ts");
const { insertLoreEntry, embedPendingLore } = await import("../src/lib/db/lore.ts");
const { upsertNpc, listNpcs } = await import("../src/lib/db/npcs.ts");
const { buildTurnRetrieval } = await import("../src/lib/dm/context-retrieval.ts");
const { buildGameStateBlock } = await import("../src/lib/dm/prompt.ts");
const { DM_SYSTEM } = await import("../src/lib/dm/prompt-rules.ts");
const { npcRosterForPrompt } = await import("../src/lib/dm/social-tools.ts");
const { shownLine } = await import("../src/lib/dm/speech.ts");
const { removeTempDir } = await import("./lib/remove-temp-dir.mjs");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ---- the table ----

const lead = createUser(`lead-${randomBytes(3).toString("hex")}`, "x");
const campaignId = createCampaign(lead.id, {
  title: "Vorelion", description: "", theme: "", maxPlayers: 4, startingLevel: 17, difficulty: "normal", gameSettings: {},
}).id;
updateStorySettings(campaignId, { textProvider: "harness", imageGenerationEnabled: false, autoImages: false });
setCampaignStatus(campaignId, "active");

const RUSEFELT_TRAIT =
  "Tall elf, ex-gladiator, a leader of the Resistance with his old friend Vinston Hill Church. Caught spoiling the army's food and sent to die in the arena so it would look like an accident, not an execution. Owes the heroes his life. Wary of guards' ears; talks freely once out of earshot, and knows Marge Satcher runs the Resistance outside the prison.";
const VINSTON_TRAIT =
  "Rebel leader, priest of Tyr: older, broad-shouldered, shaved head, scarred, the brand at his throat burning red. Held in cell 313. Rusefelt's closest friend.";
// Twenty-four NPCs, as a pack's cast runs: twenty come before Rusefelt and
// Vinston by name, so the old roster (first twenty by name) lost them both.
const cast = [
  "Aldric Pell", "Ao", "Barnaby", "Bessa Tunn", "Chief Jailer", "Corla Vey", "Dagny Holt", "Edda Marsh", "Fennick Dole",
  "Gorran Thale", "Hekemef", "Ilsa Crane", "Jory Penn", "Kench", "Lumo Ash", "Marge Satcher", "Merlin", "Mitler",
  "Nessa Brine", "Orrin Vale", "Rubick",
];
for (const name of cast) {
  upsertNpc({ campaignId, name, attitude: "indifferent", trait: `${name} of Vorelion.`, location: "Vorelion" });
}
upsertNpc({ campaignId, name: "Rusefelt", attitude: "friendly", trait: RUSEFELT_TRAIT, location: "Vorelion: The Prison" });
upsertNpc({ campaignId, name: "Vinston Hill Church", attitude: "indifferent", trait: VINSTON_TRAIT, location: "Vorelion: The Prison" });
upsertNpc({ campaignId, name: "Shtaleen", attitude: "indifferent", trait: "Hot-headed red dragonborn.", location: "The Muffled Drum" });

const note = (title, body, tags = ["dm"]) =>
  insertLoreEntry({ campaignId, category: "other", title, body, tags, visibility: "dm" });
note(
  "DM: The arena match",
  "Morning, day 2. Twelve prisoners with rusty shortswords; Rusefelt, a tall elf, has none and only defends. Subtle tricks work: a mirror flash, a well-timed alarm. Rusefelt dodges until three are left. If he lives, Enforcers lead him back to the prison through the tunnel. Rusefelt's fate goes in a note. Marge invites the heroes to a tavern near the Mage Guild at midnight.",
  ["dm", "arena"],
);
note(
  "DM: The Resistance",
  "The tavern near the Mage Guild is the Muffled Drum. In the cellar: Rubick, Marge Satcher, and the dragonborn brothers Shtaleen and Shtrooman. The leaders, Vinston Hill Church and Rusefelt, are both prisoners. Mitler wants them dead for the army stores they spoiled. They ask the heroes to break them out: only the unbranded can attack the prison.",
  ["dm", "resistance"],
);
note(
  "DM: The prison break",
  "Night of day 3. The siege-engine works next to the prison is empty at night. Its east windows look at cell 313, where Vinston is held. Rusefelt has just been moved for questioning and can't be saved tonight.",
  ["dm", "prison"],
);
note("Vorelion: The Holy District", "Temples to many gods. Hekemef, praying to Lathander, helps the honest quietly; his alms table sells revival scrolls and diamonds.", ["place"]);
note("The Tower of the Grand Magus", "Merlin's tower beside the lake. The scholar on the ground floor; an illusion on the first floor; the Golden Record above.", ["place"]);
note("Vorelion: The Coliseum", "The great arena. Enforcers guard every gate; the imperial box looks over the sand; prisoners wait in the tunnel below.", ["place"]);
note("Kench", "A demon of addiction and gambling: a slimy toad with a catfish face. He never fights; he deals, vanishes and taunts.", ["villain"]);
note("The Mage Guild", "Teleport circles, a library of prize books, an orrery whose molten sun turns over the main hall.", ["place"]);
note("Broadcast gramophones", "On every street corner a horn plays the Emperor's records; record 47 is the anthem.", ["culture"]);
await embedPendingLore(campaignId);

function say(authorType, content) {
  insertCampaignMessage({ campaignId, seq: allocateSeq(campaignId), authorType, content });
}

const REPLY_VINSTON =
  "Rusefelt glances toward the guarded stair. \"Vinston Hill Church. A fellow prisoner, older, broad-shouldered, with a brand at his throat. I don't know what part he has in this, if any.\"";
say("player", "[Swift Hand | attempt] We want to find out who is trying to harm you and why");
say("dm", "Rusefelt's eyes flick toward the guarded door. He lowers his voice. \"Why me? Marge may know more.\"");
say("player", "[Swift Hand] Who is vinstone?");
say("dm", REPLY_VINSTON);
say("player", "[Swift Hand] Is he a possible victim? Give me more details");

const roster = listNpcs(campaignId);

// ---- who is in the conversation ----

await test("the exchange is the players' newest words and the DM reply they answer", () => {
  const exchange = latestExchange(listRecentMessages(campaignId, 50));
  assert.equal(exchange.ask, "[Swift Hand] Is he a possible victim? Give me more details");
  assert.equal(exchange.reply, REPLY_VINSTON);
  assert.deepEqual(latestExchange([{ authorType: "dm", content: "Marge nods." }]), { ask: "", reply: "Marge nods." });
  assert.deepEqual(latestExchange([]), { ask: "", reply: "" });
});

await test("a question that names nobody still reaches the people the DM just voiced and named", () => {
  const partners = conversationPartners(roster, latestExchange(listRecentMessages(campaignId, 50)));
  assert.deepEqual(partners, ["Rusefelt", "Vinston Hill Church"], "each named once: the first named first");
});

await test("a name typed in lower case, by its first word, with one slip, is that NPC, ahead of the reply's", () => {
  const exchange = { ask: "Who is vinstone?", reply: "Rusefelt's eyes flick toward the guarded door." };
  assert.deepEqual(conversationPartners(roster, exchange), ["Vinston Hill Church", "Rusefelt"]);
  assert.deepEqual(conversationPartners(roster, { ask: "what about marge", reply: "" }), ["Marge Satcher"]);
  assert.deepEqual(conversationPartners(roster, { ask: "ask rusefelt again", reply: "" }), ["Rusefelt"]);
});

await test("words that only look like a name, a shared first word and a title are not a person", () => {
  const people = [
    { name: "Grand Magus Merlin" },
    { name: "Tamsin Quillfeather" },
    { name: "Tamsin Reed" },
    { name: "The Chief Jailer", aliases: ["the jailer"] },
  ];
  assert.deepEqual(conversationPartners(people, { ask: "what does merlin want?", reply: "" }), ["Grand Magus Merlin"]);
  assert.deepEqual(conversationPartners(people, { ask: "we ask tamsin", reply: "" }), [], "two Tamsins: the first word names neither");
  assert.deepEqual(conversationPartners(people, { ask: "we ask the grand chief about the magus", reply: "" }), []);
  assert.deepEqual(conversationPartners(people, { ask: "we bribe the jailer", reply: "" }), ["The Chief Jailer"]);
  assert.deepEqual(conversationPartners(people, { ask: "", reply: "" }), []);
  assert.deepEqual(conversationPartners([], { ask: "Merlin", reply: "" }), []);
  // A short word is never a slip for a name: "rubic" is not fuzzy-matched
  // under six letters, "merlins" is one slip from nothing six letters long.
  assert.deepEqual(conversationPartners([{ name: "Rubick" }], { ask: "a rubic cube", reply: "" }), []);
});

await test("at most three are in the conversation, the most named in the reply first", () => {
  const reply = "Marge nods to Rubick. Rubick, Rubick! Kench laughs. Mitler watches Marge. Barnaby wipes a mug.";
  const partners = conversationPartners(roster, { ask: "", reply });
  assert.equal(partners.length, CONVERSATION_MAX);
  assert.deepEqual(partners, ["Rubick", "Marge Satcher", "Kench"]);
});

// ---- the roster ----

await test("whoever is in the conversation leads the roster the prompt cuts at twenty, with their whole line", () => {
  const prompted = npcRosterForPrompt(campaignId);
  const byName = prompted.slice(0, 20).map((npc) => npc.name);
  assert.ok(!byName.includes("Rusefelt") && !byName.includes("Vinston Hill Church"), "the old cut lost them both");
  const ordered = orderRoster(prompted, ["Vinston Hill Church", "Rusefelt"], "The Muffled Drum");
  assert.deepEqual(
    ordered.slice(0, 3).map((npc) => [npc.name, npc.inConversation]),
    [["Vinston Hill Church", true], ["Rusefelt", true], ["Shtaleen", false]],
    "then those where the party stands",
  );
  assert.equal(ordered.length, prompted.length);
  assert.equal(ordered.filter((npc) => npc.inConversation).length, 2);
  assert.equal(rosterTrait(RUSEFELT_TRAIT, false), RUSEFELT_TRAIT.slice(0, TRAIT_SHORT), "everyone else keeps the short line");
  assert.equal(rosterTrait(RUSEFELT_TRAIT, true), RUSEFELT_TRAIT);
  assert.ok(!rosterTrait(RUSEFELT_TRAIT, false).includes("Marge"), "the short line never told the DM he talks once out of earshot, or about Marge");

  const block = buildGameStateBlock({
    campaign: getCampaignById(campaignId),
    members: [],
    sheets: [],
    recentRolls: [],
    storySummary: "",
    npcs: ordered,
  });
  assert.match(block, /- Rusefelt \[in this conversation\]: friendly, at Vorelion: The Prison \(Tall elf, ex-gladiator, a leader of the Resistance with his old friend Vinston Hill Church\./);
  assert.ok(block.includes("knows Marge Satcher runs the Resistance outside the prison."), "the whole trait shows");
  assert.match(block, /- Aldric Pell: indifferent, at Vorelion \(Aldric Pell of Vorelion\.\)/);
});

// ---- the notes ----

await test("the notes about them come their own first, then the ones that talk about them most", () => {
  const entries = [
    { id: "a", title: "Market", tags: [], body: "Rusefelt once sold fish here." },
    { id: "b", title: "Rusefelt", tags: ["npc"], body: "A tall elf." },
    { id: "c", title: "DM: The arena", tags: [], body: "Rusefelt dodges. Rusefelt falls. Rusefelt rises." },
    { id: "d", title: "Cell 313", tags: ["vinston"], body: "Where they keep him." },
    { id: "e", title: "Nothing", tags: [], body: "No one of note." },
    { id: "f", title: "Tunnel", tags: [], body: "Rusefelt and Vinston walked it." },
  ];
  const picks = loreAboutPartners(entries, [{ name: "Rusefelt" }, { name: "Vinston Hill Church" }]);
  assert.deepEqual(
    picks.map((pick) => pick.id),
    ["b", "c", "a", "d", "f"],
  );
  assert.equal(picks.length, PARTNER_LORE_MAX);
  assert.equal(picks[0].reason, "about Rusefelt, in this conversation");
  assert.equal(picks[1].reason, "names Rusefelt, in this conversation");
  assert.deepEqual(loreAboutPartners(entries, []), []);
});

await test("the turn after \"Is he a possible victim?\" carries the Resistance note and the prison's, not only the arena's", async () => {
  const history = listRecentMessages(campaignId, 50);
  const { loreBlock, loreTrace } = await buildTurnRetrieval(getCampaignById(campaignId), history);
  assert.ok(loreBlock.includes("The leaders, Vinston Hill Church and Rusefelt, are both prisoners."), loreBlock);
  assert.ok(loreBlock.includes("cell 313, where Vinston is held"), loreBlock);
  const resistance = loreTrace.picks.find((pick) => pick.title === "DM: The Resistance");
  assert.ok(resistance?.included, JSON.stringify(loreTrace.picks, null, 1));
  assert.match(resistance.reason, /in this conversation/);
  // A declared search still puts the place searched first.
  say("dm", "Rusefelt nods. \"Search the tunnel if you must.\"");
  say("player", "[Swift Hand] I search the Coliseum tunnel for anything the guards left");
  const searched = await buildTurnRetrieval(getCampaignById(campaignId), listRecentMessages(campaignId, 50));
  const order = searched.loreTrace.picks.filter((pick) => pick.included && !pick.pinned).map((pick) => pick.title);
  assert.equal(order[0], "Vorelion: The Coliseum", order.join(" | "));
  assert.ok(order.includes("DM: The arena match"), order.join(" | "));
});

await test("a turn that names nobody the table knows carries the notes it always did", async () => {
  say("dm", "The square is quiet.");
  say("player", "[Swift Hand] What does the Mage Guild's orrery look like?");
  const { loreTrace } = await buildTurnRetrieval(getCampaignById(campaignId), listRecentMessages(campaignId, 50));
  const order = loreTrace.picks.filter((pick) => pick.included && !pick.pinned);
  assert.equal(order[0]?.title, "The Mage Guild");
  assert.ok(order.every((pick) => !/in this conversation/.test(pick.reason)), JSON.stringify(order, null, 1));
});

// ---- what the DM is told ----

await test("the DM is told an NPC answers from their notes, holds back honestly, and never plays ignorant", () => {
  assert.ok(DM_SYSTEM.includes("An NPC knows what the adventure writes for them"));
  assert.ok(DM_SYSTEM.includes("a reason to hold something back, never to play ignorant"));
  assert.ok(DM_SYSTEM.includes("never claims not to know what their notes say they know"));
  assert.ok(DM_SYSTEM.includes("never repeat a gesture or a description already used in the scene"));
  assert.ok(DM_SYSTEM.includes("A check that succeeds always gets the party something it did not have."));
  assert.ok(DM_SYSTEM.includes("A willing NPC asked a fair question needs no check unless the player asks for one"));
});

await test("a successful social check says what the NPC must give", async () => {
  const source = fs.readFileSync(new URL("../src/lib/dm/social-tools.ts", import.meta.url), "utf8");
  assert.match(source, /at least one thing the party did not have/);
  assert.match(source, /Never a restatement or "I don't know" for what their notes answer\./);
});

await test("a line its tag splits off ends its bubble with a full stop; the words stay as written elsewhere", () => {
  assert.equal(shownLine("Could be,"), "Could be.");
  assert.equal(shownLine("Could be , "), "Could be.");
  assert.equal(shownLine("I only know he's here."), "I only know he's here.");
  assert.equal(shownLine("Wait—"), "Wait—");
  assert.equal(shownLine("Why me?"), "Why me?");
});

removeTempDir(dir);
console.log(`\n${passed} build 44 conversation tests passed`);
