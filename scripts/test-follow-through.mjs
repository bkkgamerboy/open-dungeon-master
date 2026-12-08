// Build 40: a reply that leaves what a player declared half done is sent
// back once. Played for real (Deicide, Crossing the Seas, Nov 2026):
//   - "Have the party leave the room, then Swift disarm the trap" came back
//     as move_party beside prose ending "whether it is disarmed remains
//     unresolved". A location call beside narration ended the turn as
//     bookkeeping, and the roll the model meant to make next never ran.
//   - A search told "finds ancient charts along with six spell scrolls" with
//     no grant_item call: nothing reached a sheet or the pack.
// Drives the real turn machine against a fake OpenAI-compatible server on a
// throwaway database; the claims reader's calls are answered by what the
// passage says, as a reader would read it.
//
// Usage: node scripts/test-follow-through.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { removeTempDir } from "./lib/remove-temp-dir.mjs";
import { answerReader, isReaderRequest } from "./lib/claims-reader.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-follow-through-"));
process.env.SQLITE_DB_PATH = path.join(dir, "test.sqlite");
process.env.DB_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.OPENAI_COMPAT_CONTEXT = "65536";

register("./lib/register-alias.mjs", import.meta.url);

const { createUser } = await import("../src/lib/db/users.ts");
const { createCampaign, setCampaignStatus, updateStorySettings, allocateSeq } = await import("../src/lib/db/campaigns.ts");
const { createSheet, getSheetById } = await import("../src/lib/db/sheets.ts");
const { createSheetSchema } = await import("../src/lib/schemas/sheet.ts");
const { insertCampaignMessage, listRecentMessages } = await import("../src/lib/db/messages.ts");
const { createEncounter, saveEncounter } = await import("../src/lib/db/encounters.ts");
const { startDmTurn, MAX_MODEL_CALLS } = await import("../src/lib/dm/turn.ts");
const { dmSystemText } = await import("../src/lib/dm/prompt.ts");
const { readerSystem, claimKindsFor, checkClaims } = await import("../src/lib/dm/claims-logic.ts");
const { ungrantedFinds, unresolvedAttempts, unresolvedPrompt, itemToolCalled } = await import("../src/lib/dm/follow-through.ts");

const LEFT_OPEN =
  "The party clears the Navigation Room, leaving Swift alone with the concealed mechanism. Swift returns to the chart table and starts working at the trap's fittings, but whether it is disarmed remains unresolved, so it is still armed for now.";
const SETUP = "Swift eases a pick into the housing and feels for the spring.";
const DISARMED = "The spring gives with a soft click: the gas trap is disarmed. What do you do?";
const SWEEP = "Swift works along the shelves and under the chart table.";
const FOUND =
  "Swift carefully searches the Navigation Room and finds ancient charts along with two spell scrolls of Revivify. What do you do?";
const OPEN_ROOM = "The corridor runs east, lit by a single lamp, with a door at its far end. What do you do?";

let script = [];
let calls = 0;
let requests = [];
let readerAsks = [];
let readerClaimsOff = false;
let sheetId = "";

function sse(res, deltas) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const delta of deltas) {
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  res.end("data: [DONE]\n\n");
}
const toolCalls = (...entries) => ({
  tool_calls: entries.map(([name, args], index) => ({
    index,
    id: `call_${name}_${calls}_${index}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  })),
});

// What a reader makes of each passage: the open attempt and the finds the
// prose states, by the party ref the request lists.
function readerClaims(body) {
  const input = String(body.messages?.[1]?.content ?? "");
  const asked = (input.match(/^Ask: (.*)$/m)?.[1] ?? "").split(", ");
  readerAsks.push(asked);
  const claims = [];
  if (readerClaimsOff) {
    return claims;
  }
  if (asked.includes("unresolved") && input.includes("remains unresolved")) {
    claims.push({ kind: "unresolved", character: sheetId, quote: "whether it is disarmed remains unresolved" });
  }
  if (asked.includes("gain") && input.includes("finds ancient charts")) {
    claims.push({ kind: "gain", character: sheetId, item: "ancient charts", quote: "finds ancient charts" });
    claims.push({ kind: "gain", character: sheetId, item: "two spell scrolls of Revivify", quote: "two spell scrolls of Revivify" });
  }
  return claims;
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    if (!req.url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (isReaderRequest(body)) {
      answerReader(res, readerClaims(body));
      return;
    }
    requests.push(body);
    const reply = script[calls] ?? "open-room";
    if (reply === "leave-and-left-open") {
      sse(res, [{ content: LEFT_OPEN }, toolCalls(["move_party", { name: "Chart Room Corridor", visionClear: true, layoutDescription: "A narrow corridor running east from the Navigation Room, lit by one lamp." }])]);
    } else if (reply === "roll-disarm") {
      sse(res, [{ content: SETUP }, toolCalls(["request_roll", { kind: "ability_check", ability: "dex", characterId: sheetId, dc: 15, reason: "disarming the gas trap" }])]);
    } else if (reply === "disarmed") {
      sse(res, [{ content: DISARMED }]);
    } else if (reply === "roll-search") {
      sse(res, [{ content: SWEEP }, toolCalls(["request_roll", { kind: "skill_check", skill: "investigation", characterId: sheetId, dc: 15, reason: "searching the Navigation Room" }])]);
    } else if (reply === "found") {
      sse(res, [{ content: FOUND }]);
    } else if (reply === "grant") {
      sse(res, [
        toolCalls(
          ["grant_item", { characterId: sheetId, name: "Ancient charts", qty: 1, reason: "found in the Navigation Room" }],
          ["grant_item", { characterId: sheetId, name: "Spell Scroll of Revivify", qty: 2, reason: "found in the Navigation Room" }],
        ),
      ]);
    } else {
      sse(res, [{ content: OPEN_ROOM }]);
    }
    calls += 1;
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

function table(title, playerLine, { fight = false } = {}) {
  const lead = createUser(`lead${randomBytes(3).toString("hex")}`, "x", { isAdmin: true });
  const campaign = createCampaign(lead.id, {
    title,
    description: "A test of the follow-through corrections.",
    theme: "a ghost ship's chart room",
    maxPlayers: 1,
    startingLevel: 5,
    difficulty: "normal",
    gameSettings: { ttsEnabled: false },
  });
  updateStorySettings(campaign.id, {
    textProvider: "custom",
    customBaseUrl: baseUrl,
    customModel: "fake",
    imageGenerationEnabled: false,
    autoImages: false,
  });
  setCampaignStatus(campaign.id, "active");
  const sheet = createSheet(
    campaign.id,
    lead.id,
    5,
    createSheetSchema.parse({
      name: "Swift",
      race: "halfling",
      class: "rogue",
      abilities: { str: 10, dex: 18, con: 12, int: 14, wis: 12, cha: 10 },
      maxHp: 33,
      ac: 15,
      hitDice: { die: "d8", total: 5, spent: 0 },
      proficiencies: {
        saves: ["dex", "int"],
        skills: ["investigation", "perception", "stealth", "sleight_of_hand"],
        languages: ["common"],
        tools: ["thieves' tools"],
        armor: ["light"],
        weapons: ["simple"],
      },
    }),
  );
  sheetId = sheet.id;
  if (fight) {
    const encounter = createEncounter(campaign.id, "Drowned crew");
    encounter.order = [{ kind: "pc", characterId: sheet.id, userId: lead.id, name: "Swift", initiative: 15 }];
    encounter.orderReady = true;
    encounter.turnIndex = 0;
    saveEncounter(encounter);
  }
  insertCampaignMessage({
    campaignId: campaign.id,
    seq: allocateSeq(campaign.id),
    authorType: "player",
    userId: lead.id,
    characterId: sheet.id,
    content: playerLine,
  });
  return campaign;
}

async function run(title, playerLine, replies, options) {
  script = replies;
  calls = 0;
  requests = [];
  readerAsks = [];
  const campaign = table(title, playerLine, options);
  await startDmTurn(campaign.id);
  const dm = listRecentMessages(campaign.id, 20).filter((m) => m.authorType === "dm");
  return { text: dm.map((m) => m.content).join("\n"), calls, requests, readerAsks };
}

// Every assistant tool call in a request's history has a result after it: a
// strict endpoint (OpenAI) refuses the request otherwise.
function assertPaired(request) {
  const answered = new Set(request.messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id));
  for (const message of request.messages) {
    for (const call of message.role === "assistant" ? (message.tool_calls ?? []) : []) {
      assert.ok(answered.has(call.id), `tool call ${call.function?.name} (${call.id}) has no result`);
    }
  }
}
const lastUser = (request) => [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";

assert.equal(MAX_MODEL_CALLS, 6, "a turn has six model calls since build 40");
console.log("ok: six model calls a turn");

// The rules the DM reads.
{
  const text = dmSystemText(false);
  const search = text.split("\n").find((line) => line.startsWith("- Searching:")) ?? "";
  for (const phrase of [
    "is resolved whole in the reply that answers it",
    "every body, every chest and the whole room or deck",
    "Make at most ONE roll for it",
    "hand over everything found with grant_item",
    "BEFORE you narrate",
    "Never stop at the first body, chest or cache",
    "never put a clock on a search the adventure gives none",
    "roll it in the reply that answers it, beside any move_party or note",
    "Never end a reply on an attempt begun with its outcome left open",
    // Build 42: what a search finds is in the adventure's notes, read first.
    "call search_lore for the place before you roll or tell the result",
    "Never tell a search in a written place as finding nothing until its notes are read",
  ]) {
    assert.ok(search.includes(phrase), `the search rule never says "${phrase}"`);
  }
  const pacing = text.split("\n").find((line) => line.startsWith("- Exploration pacing:")) ?? "";
  assert.ok(pacing.includes("These are stops for a move only"), "the pacing rule still stops a declared search at every body");
  assert.equal(text.includes("never grant items, spells, or abilities that are not on the sheet"), false, "the old rule against granting new loot still stands");
  assert.ok(text.includes("loot told but not granted does not exist"), "the sheet rule never says finds must be granted");
  console.log("ok: the search rule, the move-only stops and the loot wording are in the prompt");
}

// The reader's side, pure: the new kinds are asked only when the gate opens
// them, and checked against the party.
{
  const base = { guard: false, attacks: false, creatures: false, numbers: false, party: true, rollAsk: true, fightStart: false, speech: false, unrolled: false, aside: true };
  assert.deepEqual(claimKindsFor(base).filter((k) => k === "unresolved" || k === "gain"), []);
  assert.deepEqual(claimKindsFor({ ...base, unresolved: true, gain: true }).filter((k) => k === "unresolved" || k === "gain"), ["unresolved", "gain"]);
  assert.deepEqual(claimKindsFor({ ...base, party: false, unresolved: true, gain: true }).filter((k) => k === "unresolved" || k === "gain"), []);
  const system = readerSystem(["investigation"], false);
  assert.ok(system.includes('"kind":"unresolved"') && system.includes('"kind":"gain"'));
  assert.ok(system.includes("unless the kind is unresolved"), "the attempts rule still forbids the one kind about attempts");
  // Build 42: "Swift searches the chamber, examining the orrery..." and then
  // the room's exits, with no word of what the search turned up.
  assert.ok(system.includes("A search told as being made"), "a search told with no result is an open attempt");
  assert.ok(system.includes("even when the passage goes on to describe the room or its exits"));
  const sendBack = unresolvedPrompt([{ kind: "unresolved", character: "pc1", quote: "Swift searches the chamber" }], () => "Swift");
  assert.match(sendBack, /stopped before Swift's attempt was settled/);
  assert.match(sendBack, /call search_lore for the place too, and grant_item every find before you tell it/);
  const context = {
    kinds: ["unresolved", "gain"],
    text: FOUND + " " + LEFT_OPEN,
    attackRefs: new Set(),
    creatureRefs: new Set(),
    party: new Map([["pc1", "Swift"]]),
    leveledSpells: new Set(),
    normalizeSpell: (s) => s,
    skills: new Set(),
    spent: new Map(),
    speakers: new Map(),
  };
  const kept = checkClaims(
    [
      { kind: "unresolved", character: "pc1", quote: "whether it is disarmed remains unresolved" },
      { kind: "unresolved", character: "nobody", quote: "whether it is disarmed remains unresolved" },
      { kind: "gain", character: "party", item: "ancient charts", quote: "finds ancient charts" },
      { kind: "gain", character: "pc1", item: "a crown", quote: "a crown of gold" },
      { kind: "gain", character: "pc1", item: "", quote: "finds ancient charts" },
    ],
    context,
  );
  assert.deepEqual(kept.map((c) => `${c.kind}:${c.character}`), ["unresolved:pc1", "gain:party"], "only claims on the party, quoting the passage, survive");
  assert.equal(unresolvedAttempts(kept).length, 1);
  assert.equal(ungrantedFinds(kept, ["request_roll"]).length, 1);
  assert.equal(ungrantedFinds(kept, ["request_roll", "grant_item"]).length, 0, "a turn that granted something is not sent back");
  assert.equal(itemToolCalled(["modify_gold"]), true);
  console.log("ok: the reader's new kinds are gated and checked");
}

// The trap: move_party beside prose that leaves the disarm open.
{
  const result = await run(
    "Disarm after leaving",
    "Have the party leave the room, then Swift disarm the trap",
    ["leave-and-left-open", "roll-disarm", "disarmed"],
  );
  assert.ok(result.readerAsks[0].includes("unresolved"), `the reader was not asked for an open attempt: ${result.readerAsks[0]}`);
  assert.equal(result.calls, 3, `expected the roll and its narration after the correction, got ${result.calls} calls`);
  assert.match(lastUser(result.requests[1]), /stopped before Swift's attempt was settled/);
  assert.match(lastUser(result.requests[1]), /do not call them again/);
  assert.ok(result.text.includes(DISARMED), `the disarm was never told: ${result.text}`);
  assert.equal(result.text.includes("remains unresolved"), false, "the left-open prose reached the table");
  assert.ok(result.text.includes("[roll:"), "no roll card: the disarm was never rolled");
  for (const request of result.requests) {
    assertPaired(request);
  }
  console.log("ok: move_party + an attempt left open -> sent back once, rolled, told whole (3 calls)");
}

// Before the fix, the same reply ended the turn on its first call. A reader
// that sees nothing open keeps that: the correction only answers what it reads.
{
  readerClaimsOff = true;
  const result = await run("Disarm, nothing read", "Have the party leave the room", ["leave-and-left-open"]);
  readerClaimsOff = false;
  assert.equal(result.calls, 1, "a move beside narration with nothing open is still bookkeeping");
  console.log("ok: move_party + narration with nothing open -> still one call");
}

// The search: rolled, told, granted by nothing -> sent back to grant.
{
  const result = await run("Search the chart room", "Swift searches the Navigation Room", ["roll-search", "found", "grant", "found"]);
  assert.equal(result.calls, 4, `expected roll, told, grant, retold; got ${result.calls} calls`);
  assert.ok(result.readerAsks.some((asked) => asked.includes("gain")), "the reader was never asked for finds");
  assert.match(lastUser(result.requests[2]), /hands the party things no tool gave them/);
  assert.match(lastUser(result.requests[2]), /two spell scrolls of Revivify \(Swift\)/);
  const sheet = getSheetById(sheetId);
  const carried = JSON.stringify(sheet.equipment ?? sheet.inventory ?? sheet);
  assert.ok(/Spell Scroll of Revivify/i.test(carried), "the scrolls never reached Swift's sheet");
  assert.ok(/Ancient charts/i.test(carried), "the charts never reached Swift's sheet");
  assert.equal((result.text.match(/finds ancient charts/g) ?? []).length, 1, "the finds were told twice");
  for (const request of result.requests) {
    assertPaired(request);
  }
  console.log("ok: a search told but not granted -> sent back once, granted, told once (4 calls)");
}

// In a fight an attempt is the action tools': the reader is not asked.
{
  const result = await run("Shove in a fight", "Swift looks around the deck", ["open-room"], { fight: true });
  assert.ok(result.readerAsks.length > 0, "the reader never ran");
  assert.equal(result.readerAsks[0].includes("unresolved"), false, "an open attempt was asked in a fight");
  console.log("ok: in a fight the reader is not asked for open attempts");
}

server.close();
removeTempDir(dir);
console.log("PASS: an attempt left open is rolled and a find told is granted, in the turn that answers it.");
