// Issue 305: which world lore entries ride a DM turn. Every close match up
// to a cap rides, a lone strong match rides alone, a tag the moment names
// gathers its small set, and the block fits a budget measured from the
// window by shortening excerpts before leaving anything out, naming what it
// left out. Pure: real lexical scores over a fixture corpus, made-up
// similarities where the meaning signal is under test.
import assert from "node:assert/strict";
import { register } from "node:module";

register("./lib/register-alias.mjs", import.meta.url);

const { CLOSE_SHARE, LORE_BUDGET_MAX, LORE_BUDGET_MIN, LORE_PICK_MAX, LORE_SEARCH_BUDGET_MAX, declaresSearch, loreBudgetChars, selectLore } =
  await import("../src/lib/dm/lore-selection.ts");
const { computeIdf, lexicalScore } = await import("../src/lib/dm/fusion-logic.ts");
const { LORE_EXCERPT_STEPS, PINNED_EXCERPT, SEARCH_EXCERPT_STEPS, loreExcerpt, renderLoreBlock } = await import(
  "../src/lib/dm/world-lore-logic.ts"
);
const { computeBudgets, promptWindowTokens, CHARS_PER_TOKEN } = await import("../src/lib/dm/context-budget.ts");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const entry = (id, title, body, extra = {}) => ({
  id,
  campaignId: "c",
  category: "geography",
  title,
  body,
  tags: [],
  pinned: false,
  visibility: "party",
  imagePath: "",
  audience: null,
  attachmentPath: "",
  style: "plain",
  createdAt: "",
  updatedAt: "",
  ...extra,
});

// The scene with four ways in, and a city's worth of other lore.
const CORPUS = [
  entry("north", "The North Gate", "The North Gate of Vharn opens at dawn; the Watch checks every cart and turns away anyone without a writ."),
  entry("drowned", "The Drowned Gate", "Where the river enters Vharn, an old gate lies half under water. Swimmers can pass beneath it at low tide."),
  entry("tanners", "The Tanners' Gate", "The tanners' gate stinks of lye. Its guards take bribes and look the other way after dark."),
  entry("kings", "The Old King's Gate", "Bricked up a century ago, the old king's gate still has a postern the smugglers use."),
  entry("brewers", "The Brewers' Guild", "The guild sets the price of ale in Vharn and collects dues from every tavern keeper."),
  entry("moon", "Moon Worship", "The moon cult meets in the reed beds and sings to the drowned."),
  entry("salt", "The Salt Road", "Caravans carry salt north along the old road, three weeks to the mountain passes."),
  entry("harvest", "Harvest Festival", "At the end of summer the farmers burn a straw giant and dance until morning."),
  entry("lich", "The Lich of the Fens", "A lich sleeps beneath the fens and dreams of the kingdom it lost."),
  entry("ferry", "The Ferryman", "The ferryman charges a silver piece a head and never speaks of what he saw on the water."),
];

// The moment as context-retrieval.ts builds it: the scene line and the
// players' words, and the players' words alone as the ask.
const moment = (ask, scene = "Outside the walls of Vharn at dusk") => ({ scene, ask, query: [scene, ask].filter(Boolean).join("\n") });
function pick(ask, corpus = CORPUS, similarity = () => null, scene, askSimilarity = similarity) {
  const candidates = corpus.map((value) => ({
    id: value.id,
    title: value.title,
    tags: value.tags,
    body: value.body,
    similarity: similarity(value),
    askSimilarity: askSimilarity(value),
  }));
  return selectLore(candidates, moment(ask, scene), "english");
}

// What the default embedder (Xenova/all-MiniLM-L6-v2) answered for this
// city, "The <title>\n<body>" against the moment (scene line and ask) and
// against the ask alone, measured once and kept here so the meaning rule is
// tested on real numbers.
const MINILM = {
  ferryman: {
    whole: { ferry: 0.395, drowned: 0.372, brewers: 0.365, north: 0.33, tanners: 0.21, salt: 0.183, lich: 0.158, kings: 0.145, moon: 0.12, harvest: 0.072 },
    ask: { ferry: 0.453, drowned: 0.202, brewers: 0.2, salt: 0.188, kings: 0.14, north: 0.087, moon: 0.068, tanners: 0.052, lich: 0.027, harvest: 0.016 },
  },
  unseen: {
    whole: { north: 0.436, drowned: 0.393, lich: 0.295, tanners: 0.285, brewers: 0.268, moon: 0.16, salt: 0.146, kings: 0.13, ferry: 0.118, harvest: 0.078 },
    ask: { north: 0.261, lich: 0.256, drowned: 0.24, tanners: 0.224, moon: 0.174, kings: 0.16, salt: 0.145, ferry: 0.141, brewers: 0.07, harvest: 0.056 },
  },
};
const ids = (selection) => selection.picked.map((pick) => pick.id);

test("an ask for every way in brings all four gates and nothing else", () => {
  const selection = pick("What are all the gates we could use to get in?");
  assert.deepEqual(ids(selection).sort(), ["drowned", "kings", "north", "tanners"], JSON.stringify(selection));
  assert.ok(selection.picked.every((entry) => entry.reason.startsWith('the ask names it ("gate")')), JSON.stringify(selection.picked));
  assert.ok(!selection.held.some((held) => held.close), "nothing close was held back");
  assert.ok(!ids(selection).includes("brewers"), "the guild shares only the city's name");
});

test("one strong match rides alone, with no weak company", () => {
  const selection = pick("How much does the ferryman charge to cross?");
  assert.deepEqual(ids(selection), ["ferry"], JSON.stringify(selection));
  // No scene line and no name in the ask: the body decides. (Overlap cannot
  // tell an incidental rare word from the subject: "anyone" would match the
  // North Gate's "anyone without a writ" as strongly as "lye" matches the
  // tanners. The meaning signal separates those when the embedder runs.)
  assert.deepEqual(ids(pick("Where could we buy lye?", CORPUS, () => null, "")), ["tanners"]);
});

test("a moment that names nothing in the lore brings nothing", () => {
  const selection = pick("I draw my sword and wait.", CORPUS, () => null, "A clearing in the woods");
  assert.deepEqual(selection.picked, []);
});

test("meaning admits what stands out to both the moment and the ask, and nothing when it is flat", () => {
  const ask = "Where might we slip into the city unseen?";
  const near = { north: 0.71, drowned: 0.78, tanners: 0.8, kings: 0.76 };
  const selection = pick(ask, CORPUS, (value) => near[value.id] ?? 0.42 + (value.id.length % 3) * 0.02, "");
  assert.deepEqual(ids(selection).sort(), ["drowned", "kings", "north", "tanners"], JSON.stringify(selection));
  assert.ok(selection.picked.every((entry) => entry.reason.includes("meaning matches")));
  // Every entry as near as the next: no signal, nothing rides on meaning.
  const flat = pick(ask, CORPUS, () => 0.9, "");
  assert.deepEqual(flat.picked, []);
});

test("on the default embedder's own numbers: the scene's city name and a stray word in the ask pad nothing", () => {
  // The ferryman question: with the scene line the Drowned Gate, the guild
  // and the North Gate stand within half the way to the ferryman; asked
  // alone they do not. Only the ferryman rides.
  const ferry = pick("How much does the ferryman charge to take us across?", CORPUS, (value) => MINILM.ferryman.whole[value.id], undefined, (value) => MINILM.ferryman.ask[value.id]);
  assert.deepEqual(ids(ferry), ["ferry"], JSON.stringify(ferry));
  // Slipping in unseen: the ask alone puts the lich beside the North Gate;
  // with the scene it is far behind. The two gates both readings agree on ride.
  const unseen = pick("Where might we slip into the city unseen?", CORPUS, (value) => MINILM.unseen.whole[value.id], undefined, (value) => MINILM.unseen.ask[value.id]);
  assert.deepEqual(ids(unseen).sort(), ["drowned", "north"], JSON.stringify(unseen));
  assert.ok(unseen.held.some((held) => held.id === "lich" && !held.close) || !ids(unseen).includes("lich"));
});

test("a tag the ask names gathers its set; a word on everything is a theme, not a set", () => {
  const tagged = CORPUS.map((value) => (["north", "drowned", "tanners", "kings"].includes(value.id) ? { ...value, tags: ["entrances"] } : value));
  const selection = pick("Remind me of the entrances.", tagged);
  assert.deepEqual(ids(selection).sort(), ["drowned", "kings", "north", "tanners"]);
  assert.ok(selection.picked.every((entry) => entry.reason.startsWith('the ask names it ("entrances")')));
  const everywhere = CORPUS.map((value) => ({ ...value, tags: ["vharn"] }));
  const broad = pick("Let's go into Vharn.", everywhere);
  assert.deepEqual(ids(broad), [], `the city's own name does not pull the whole city in (${ids(broad)})`);
});

test("past the cap the close matches are held back, named as close", () => {
  const gates = Array.from({ length: 9 }, (_, index) => entry(`g${index}`, `Gate ${index}`, `Gate number ${index} of the city wall.`));
  // Nine gates in a city's worth of lore: a set, not the theme.
  const filler = Array.from({ length: 12 }, (_, index) => entry(`f${index}`, `Street ${index}`, `Cobbles and puddles on street ${index}.`));
  const selection = pick("Which gate do we take?", [...gates, ...CORPUS.slice(4), ...filler]);
  assert.equal(selection.picked.length, LORE_PICK_MAX);
  const capped = selection.held.filter((held) => held.close);
  assert.equal(capped.length, 3);
  assert.match(capped[0].reason, /^over the cap of 6 entries a turn \(the ask names it/);
  assert.equal(CLOSE_SHARE, 0.5);
});

test("the lore budget is measured from the window, inside its bounds", () => {
  let previous = 0;
  for (const window of [4_096, 8_192, 16_384, 32_768, 65_536, 131_072, 262_144]) {
    const retrieval = computeBudgets(promptWindowTokens(window, 9_000)).retrieval;
    const budget = loreBudgetChars(retrieval, 0);
    assert.ok(budget >= LORE_BUDGET_MIN && budget <= LORE_BUDGET_MAX, `${window}: ${budget}`);
    assert.ok(budget >= previous, "a larger window never shrinks it");
    if (retrieval * CHARS_PER_TOKEN >= LORE_BUDGET_MIN) {
      assert.ok(budget <= retrieval * CHARS_PER_TOKEN, `${window}: inside the retrieval share`);
    }
    previous = budget;
  }
  assert.equal(loreBudgetChars(2_000, 3_000), 5_000, "house rules come off the share");
  assert.equal(loreBudgetChars(0, 0), LORE_BUDGET_MIN);
  assert.equal(loreBudgetChars(Number.NaN, 0), LORE_BUDGET_MIN);
});

const long = (title, paragraphs, extra = {}) => entry(title.toLowerCase().replace(/\W+/g, "-"), title, paragraphs.join("\n\n"), extra);

test("concise excerpts let every pick fit before any is left out", () => {
  const picks = CORPUS.slice(0, 6).map((value) => ({ entry: { ...value, body: `${value.body} ${"More of the same history. ".repeat(20)}` }, reason: "words match" }));
  const wide = renderLoreBlock({ pinned: [], picked: picks, budget: 6_000 });
  assert.ok(picks.every(({ entry: value }) => wide.text.includes(value.title)));
  assert.ok(wide.trace.picks.every((pick) => pick.included && !/excerpt/.test(pick.reason)), "full excerpts when there is room");
  const tight = renderLoreBlock({ pinned: [], picked: picks, budget: 1_100 });
  assert.ok(tight.trace.picks.every((pick) => pick.included), "all six still ride");
  // Every pick fits at the shared length first; what that leaves goes to
  // the nearest in rank order (build 42), so the last stays short.
  assert.match(tight.trace.picks.at(-1).reason, /excerpt (220|160|120) characters/);
  const sizeOf = (pick) => Number(/excerpt (\d+) characters/.exec(pick.reason)?.[1] ?? Infinity);
  assert.ok(sizeOf(tight.trace.picks[0]) >= sizeOf(tight.trace.picks.at(-1)), "the nearest pick is never cut shorter than the last");
  assert.ok(tight.trace.chars <= tight.trace.budgetChars, `${tight.trace.chars} of ${tight.trace.budgetChars}`);
});

test("what the budget or the cap leaves out is named in the prompt and traced with its reason", () => {
  const pinned = Array.from({ length: 3 }, (_, index) => entry(`p${index}`, `Pinned ${index}`, "p".repeat(300), { pinned: true }));
  const picks = CORPUS.slice(0, 4).map((value) => ({ entry: value, reason: "words match" }));
  const held = [
    { entry: CORPUS[5], reason: "over the cap of 6 entries a turn (words match)", close: true },
    { entry: CORPUS[6], reason: "a near match (rank 7), not close enough to ride", close: false },
  ];
  const { text, trace } = renderLoreBlock({ pinned, picked: picks, held, budget: 1_300 });
  const lines = text.split("\n").slice(1);
  assert.ok(lines.slice(0, 3).every((line) => line.includes("Pinned")), "pinned first");
  const closing = lines.at(-1);
  assert.match(closing, /^Also bearing on this moment, left out for room \(search_lore reads them\): /);
  assert.ok(closing.includes(CORPUS[5].title), "a capped close match is named");
  assert.ok(!closing.includes(CORPUS[6].title), "a weak near match is not");
  const outByBudget = trace.picks.filter((pick) => !pick.included && /over the lore budget/.test(pick.reason));
  assert.ok(outByBudget.length >= 1, JSON.stringify(trace.picks));
  for (const pick of outByBudget) assert.ok(closing.includes(pick.title), `${pick.title} is named`);
  assert.ok(trace.picks.find((pick) => pick.id === CORPUS[6].id).weak);
  assert.ok(trace.chars <= trace.budgetChars, `${trace.chars} of ${trace.budgetChars}`);
  // Pinned entries that do not fit are held back the same way, never cut mid-list silently.
  const crowded = renderLoreBlock({ pinned: Array.from({ length: 8 }, (_, index) => entry(`q${index}`, `Pin ${index}`, "q".repeat(300), { pinned: true })), picked: picks, budget: 900 });
  assert.ok(crowded.trace.picks.some((pick) => pick.pinned && !pick.included && /pinned; held back/.test(pick.reason)));
  assert.match(crowded.text, /left out for room/);
});

test("a long body shows the passage nearest the moment; a secret keeps its marker", () => {
  const body = long("Chronicle", [
    "The founding of the city took three generations of stubborn farmers.",
    "x".repeat(200),
    "In the third winter the ferryman drowned and the river took his boat.",
    "y".repeat(200),
  ]);
  const query = "what happened to the ferryman";
  const idf = computeIdf([query], "english");
  const excerpt = loreExcerpt(body, 160, (text) => lexicalScore(query, text, idf, "english"));
  assert.match(excerpt, /ferryman drowned/);
  const secret = entry("s", "The Inn", `The inn is warm.\n\n:::secret\nThe innkeeper is the cult's ear.\n:::\n\n${"z".repeat(400)} ferryman`);
  const kept = loreExcerpt(secret, 160, (text) => lexicalScore(query, text, idf, "english"));
  assert.match(kept, /^The inn is warm\.\n\n\(SECRET, the party does not know: The innkeeper is the cult's ear\.\)/);
  assert.equal(loreExcerpt(entry("short", "Short", "Brief."), 300), "Brief.");
  assert.equal(LORE_EXCERPT_STEPS[0], 2_000, "the full excerpt is 2,000 characters since build 42 (was 300)");
  assert.equal(PINNED_EXCERPT, 2_000);
  assert.equal(SEARCH_EXCERPT_STEPS[0], 12_000);
});

// Build 42, played for real (Deicide, Gambler's Cove, Dec 2026): a pinned
// DM note on the ruins ran area by area, and its tower section listed five
// flooded floors with the workshop's potions four lines below the tower's
// name. Fifty words of the note showed the DM the heading; the party
// searched an invented landing and found nothing. Then an orrery in a
// second, unpinned note: its molten gold sun was described past the cut.
const RUINS = long(
  "DM: The ruins, area by area",
  [
    "The ruins of Vorelion spread over miles of jungle and swamp. " + "Broken avenues run between collapsed towers. ".repeat(40),
    "11. SWAMP WALKWAYS. Under the Defying Bridge the city has sunk into swamp. Rotten walkways cross it; anyone crossing makes a Dexterity save or falls in among the venom trolls.",
    "13. ROCKET SPELLJAMMER. A strange, unfinished construction swallowed by vines. Nothing to take.",
    "16. THE VAULT. Deep in the hill at the far end of the Defying Bridge: a fifty-foot cube lined with adamantine. It is empty; claw marks and dragon scales.",
    [
      "17. TOWER OF THE GRAND MAGUS. In the lake, a tiled roof just above the water. Five floors, spiral stairs in each room's corner:",
      "- 5th, Observatory: partly flooded. A golden telescope fused to its mount.",
      "- 4th, Bedroom: fully flooded. A rotten four-poster, an empty chest.",
      "- 3rd, Library: flooded, dim. An aboleth lives here.",
      "- 2nd, Workshop: flooded, murky. Floating among broken tools: a Potion of Heroism and a Potion of Invulnerability, and a Diamond (1,000 gp) on the worktable among half-cut gems.",
      "- 1st, Music Room: flooded. Two pieces of a golden disc.",
      "- Ground, Entrance Hall: half collapsed, mud and weed.",
    ].join("\n"),
    "18. GARDENS. Huge overgrown parks. Tribes of apes pelt strangers with fruit; Oldbark the treant walks with polite heroes. " + "Vines and flowers everywhere. ".repeat(60),
  ],
  { visibility: "dm", pinned: true },
);
const GUILD = long("DM: The Mage Guild and Omega", [
  "THE GREAT HALL. A red carpet runs to a grand stair; cranium rats nest beneath it. " + "Dust lies thick on everything. ".repeat(30),
  "THE LIBRARY. Two iron golems walk the aisles. A huge painting covers the main wall. " + "Swarms of flying books flap about. ".repeat(20),
  "TOP FLOOR. Student rooms (one has a spitting mimic posing as a chest), the professor's quarters, and the astronomy room.",
  "- Professor's quarters: an invisible imp jeers at the heroes and hides a Necklace of Fireballs in the wall.",
  "- Astronomy room: a perfect floating orrery. Its sun is a ball of molten gold the size of a melon; it must be cooled before anyone can carry it, and then it sets into a Golden Sun Icon (1,000 gp). One moon is a Moonstone (1,000 gp).",
]);
const scorer = (query) => {
  const idf = computeIdf([query], "english");
  return (text) => lexicalScore(query, text, idf, "english");
};
const excerptFor = (query) => (value, max) => loreExcerpt(value, max, scorer(query));

test("a pinned note shows the stretch nearest the moment, not its first lines", () => {
  const query = "Inside the sunken tower\nSwift swims down to the workshop and searches the worktable";
  const { text } = renderLoreBlock({ pinned: [RUINS], picked: [], budget: LORE_BUDGET_MAX, excerpt: excerptFor(query) });
  assert.match(text, /2nd, Workshop/, "the workshop's floor reaches the DM");
  assert.match(text, /Diamond \(1,000 gp\)/, "and what lies in it");
  assert.match(text, /3rd, Library/, "with the floors either side, so the DM can place it");
  assert.ok(!/The ruins of Vorelion spread/.test(text), "the note's opening is not what rides");
  // A pinned note used to show its first 300 characters whatever the moment.
  const old = loreExcerpt(RUINS, 300);
  assert.ok(!/Workshop/.test(old), `the old pinned excerpt never reached the tower: ${old}`);
  // With no scorer (no moment to read), the head, as before.
  assert.match(loreExcerpt(RUINS, PINNED_EXCERPT), /^The ruins of Vorelion/);
});

test("a long excerpt is the best passage and its neighbours, marked where it is cut", () => {
  const excerpt = loreExcerpt(GUILD, 2_000, scorer("we search the astronomy room and the orrery"));
  assert.ok(excerpt.length <= 2_000, `${excerpt.length}`);
  assert.match(excerpt, /molten gold/);
  assert.match(excerpt, /Professor's quarters/, "the passage before rides beside it");
  assert.match(excerpt, /^\.\.\. /, "a cut at the front is marked");
  // A short body is whole, unmarked.
  assert.equal(loreExcerpt(entry("short", "Short", "Brief."), 2_000, scorer("brief")), "Brief.");
});

test("a declared search is read from the players' words", () => {
  for (const ask of [
    "Swift searches the chamber",
    "[Swift | attempt] We search the room",
    "Loot the bodies",
    "Isabel checks the desk for a false bottom",
    "we look around the observatory",
    "Kramer examines the orrery",
    "Swift goes through the drawers",
    "Should we search it first?",
  ]) {
    assert.ok(declaresSearch(ask), ask);
  }
  for (const ask of ["We head for the Mage Guild", "Kramer casts Eldritch Blast at the golem", "I research the history of Vorelion", "What do we know about Rubick?", ""]) {
    assert.ok(!declaresSearch(ask), ask);
  }
});

test("a search turn lets the nearest note ride whole, inside a larger budget only a search gets", () => {
  assert.equal(loreBudgetChars(1_000_000, 0), LORE_BUDGET_MAX);
  assert.equal(loreBudgetChars(1_000_000, 0, true), LORE_SEARCH_BUDGET_MAX);
  assert.equal(loreBudgetChars(1_000, 0, true), 4_000, "a small window's share still bounds a search");
  const big = { ...GUILD, body: `${GUILD.body}\n\n${"THE KITCHEN. Broken crockery floats in the air. ".repeat(80)}` };
  const others = CORPUS.slice(0, 3).map((value) => ({ entry: value, reason: "words match" }));
  const picked = [{ entry: big, reason: "the ask names it" }, ...others];
  const query = "we search the astronomy room";
  const plain = renderLoreBlock({ pinned: [], picked, budget: loreBudgetChars(1_000_000, 0), excerpt: excerptFor(query) });
  const search = renderLoreBlock({
    pinned: [],
    picked,
    budget: loreBudgetChars(1_000_000, 0, true),
    excerpt: excerptFor(query),
    steps: SEARCH_EXCERPT_STEPS,
  });
  assert.ok(big.body.length > 2_000 && big.body.length < 12_000, `${big.body.length}`);
  assert.ok(search.text.includes(big.body.slice(0, 200)) && search.text.includes(big.body.slice(-200)), "the whole note rides on a search");
  assert.ok(!plain.text.includes(big.body.slice(-200)) || !plain.text.includes(big.body.slice(0, 200)), "an ordinary turn keeps an excerpt");
  assert.match(plain.text, /molten gold/, "though the excerpt still holds the room asked about");
  assert.ok(search.trace.picks.every((pick) => pick.included));
  assert.ok(search.trace.chars <= search.trace.budgetChars && plain.trace.chars <= plain.trace.budgetChars);
});

test("a secret entry is marked in the prompt and in the trace", () => {
  const secret = entry("sec", "The Tanners' Bribe", "The captain of the tanners' gate is the cult's.", { visibility: "dm" });
  const { text, trace } = renderLoreBlock({ pinned: [], picked: [{ entry: secret, reason: "words match" }], budget: 1_000 });
  assert.match(text, /The Tanners' Bribe \(SECRET: the party does not know this\)/);
  assert.equal(trace.picks[0].secret, true);
});

console.log(`test-lore-selection: ${passed} passed`);
