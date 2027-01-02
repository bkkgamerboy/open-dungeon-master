// Build 48: Hide and the player's map agree on who is watching.
//
// Played for real (2 Jan 2027, the colonnade of Odyssey 2): Torin's Hide was
// refused four times because "Vengeful Specter 2 sees them clearly", an enemy
// his map did not show. The Hide gate read bare sight lines; the map also
// leaves out enemies still hidden and those past the dim light. And the DM
// had told the table of specters rising from the snow without reveal_enemy.
import assert from "node:assert/strict";
import "./lib/enforce-world.mjs"; // first: it opens the test database
import "./lib/enforce-world.mjs"; // first: it opens the test database
import { suite } from "./lib/enforce-harness.mjs";
import * as z from "./lib/enforce-zones.mjs";
import { layMap } from "./lib/enforce-spells.mjs";
import { TRAINED } from "./lib/enforce-combat.mjs";

const { test, finish } = suite("test-build48-hide");
const { dice, clearDice } = await import("./lib/enforce-world.mjs");
const { getDatabase } = await import("../src/lib/db/core.ts");
const { getClock, setClock } = await import("../src/lib/db/clock.ts");
const { buildPlayerMapView, enemiesOnMapOf } = await import("../src/lib/battlemap/view.ts");
const { enemiesToldOf, revealTold } = await import("../src/lib/dm/reveal.ts");

const TORIN = { name: "Torin", race: "Halfling", class: "rogue", level: 5, abilities: { dex: 18 }, proficiencies: { ...TRAINED, skills: ["stealth"] } };
const db = getDatabase();

// One rogue, one enemy `tiles` squares east on an open board or `rows`.
async function stage({ tiles = 7, hour = 12, sky = "clear", prec = 0, hidden = false, rows = null, passive = 10 } = {}) {
  const t = await z.board([TORIN], { 0: { x: 4, y: 4 }, e0: { x: 4 + tiles, y: 4 } }, { stats: { senses: { passivePerception: passive } } });
  const w = t.world;
  const [hero] = t.sheets;
  const [foe] = t.enemies;
  if (rows) await layMap(w, rows, { [hero.id]: { x: 4, y: 4 }, [foe.id]: { x: 4 + tiles, y: 4 } });
  const clock = getClock(w.campaignId);
  setClock(w.campaignId, { ...clock, instant: Math.floor(clock.instant / 1440) * 1440 + hour * 60, weather: { sky, temperature: "cold", wind: "calm", precipitation: prec } });
  db.prepare("UPDATE battle_maps SET outdoors = 1, ambient = 'bright' WHERE id = ?").run(z.mapOf(w).id);
  db.prepare("UPDATE battle_tokens SET hidden = ? WHERE ref_id = ?").run(hidden ? 1 : 0, foe.id);
  z.holdTurn(w, hero.id);
  const shown = () => buildPlayerMapView(w.campaignId, w.sheet(hero.id).userId).tokens.some((token) => token.refId === foe.id);
  const hide = async (...faces) => {
    dice(...faces);
    const out = await w.invoke("take_action", { characterId: hero.id, action: "hide", bonus: true });
    clearDice();
    return out;
  };
  return { w, hero, foe, shown, hide, isHidden: () => w.sheet(hero.id).conditions.includes("hidden") };
}

for (const [label, setup] of [
  ["still hidden in the snow", { hidden: true }],
  ["35 ft off at dusk", { hour: 18 }],
  ["35 ft off in driving rain", { hour: 16, sky: "rain", prec: 2 }],
]) {
  await test(`an enemy the player's map does not show (${label}) never refuses the hide`, async () => {
    const s = await stage(setup);
    assert.equal(s.shown(), false, "the case is not the one played: the map shows it");
    const out = await s.hide(20, 20);
    assert.equal(out.ok, true, out.error);
    assert.equal(out.result.hidden, true);
    assert.equal(s.isHidden(), true);
  });
}

await test("its passive Perception still counts against the Stealth roll", async () => {
  const s = await stage({ hidden: true, passive: 30 });
  const out = await s.hide(2, 2);
  assert.equal(out.ok, true, out.error);
  assert.equal(out.result.vsPassivePerception, 30);
  assert.equal(s.isHidden(), false);
});

await test("an enemy on the map in the open still refuses, and nothing is spent", async () => {
  const s = await stage();
  assert.equal(s.shown(), true);
  const out = await s.hide(20, 20);
  const error = out.error ?? out.result?.error;
  assert.match(error, /35 ft away/);
  assert.match(error, /No square they can still walk to/);
  assert.equal(s.isHidden(), false);
  assert.notEqual(s.w.encounter().turnBudget?.bonusUsed, true);
});

await test("the square a refusal names is one where the hide then works", async () => {
  const rows = z.OPEN();
  rows[2] = rows[2].slice(0, 6) + "#" + rows[2].slice(7);
  const s = await stage({ rows });
  const out = await s.hide(20, 20);
  const error = out.error ?? out.result?.error;
  const at = /\((\d+),(\d+)\), (\d+) ft of movement/.exec(error);
  assert.ok(at, error);
  z.place(s.w, s.hero.id, Number(at[1]), Number(at[2]));
  const again = await s.hide(20, 20);
  assert.equal(again.ok, true, again.error);
  assert.equal(s.isHidden(), true);
});

await test("the map's own list and the drawn map agree", async () => {
  for (const setup of [{}, { hidden: true }, { hour: 18 }, { hour: 18, tiles: 5 }, { hour: 23 }]) {
    const s = await stage(setup);
    assert.equal(enemiesOnMapOf(s.w.campaignId, z.mapOf(s.w), s.w.sheet(s.hero.id)).has(s.foe.id), s.shown(), JSON.stringify(setup));
  }
});

// ---- the story shows one ----
const specters = (...hidden) => [1, 2, 3].map((n) => ({ id: `s${n}`, name: `Vengeful Specter ${n}`, hidden: hidden.includes(n) }));
const dead = { id: "h", name: "Horned Dead", hidden: false };

await test("the colonnade's own lines each bring out the right specter", () => {
  assert.deepEqual(
    enemiesToldOf("The Vengeful Specter tears free of the snow, its shape now visible among the pillars.", [...specters(1, 2, 3), dead], ["s1", "s3", "s2"], ["s1"]),
    ["s1"],
  );
  assert.deepEqual(
    enemiesToldOf("A second Vengeful Specter rises into view from the snow, while the Horned Dead lumbers closer.", [...specters(2, 3), dead], ["h", "s2", "s1", "s3"], ["h", "s2"]),
    ["s2"],
  );
  assert.deepEqual(enemiesToldOf("A third Vengeful Specter reveals itself.", [...specters(3), dead], ["s3", "h", "s2"], ["s3"]), ["s3"]);
  assert.deepEqual(enemiesToldOf("Vengeful Specter 2 glides closer.", specters(2, 3), ["s3"], ["s3"]), ["s2"]);
});

await test("an ambusher the story has not shown stays hidden", () => {
  assert.deepEqual(enemiesToldOf("The Horned Dead swings at Lyra.", [...specters(2, 3), dead], ["h", "s2"], ["h", "s2"]), []);
  assert.deepEqual(enemiesToldOf("The Vengeful Specter drifts toward Lyra.", specters(2, 3), ["s1", "s2"], ["s1"]), []);
  const bandits = [{ id: "a", name: "Goblin", hidden: true }, { id: "b", name: "Goblin Boss", hidden: false }];
  assert.deepEqual(enemiesToldOf("The Goblin Boss laughs.", bandits, [], []), []);
});

await test("on the board: told of, it is on the player's map", async () => {
  const s = await stage({ hidden: true });
  const name = s.w.encounter().order.find((entry) => entry.enemyId === s.foe.id)?.name ?? s.foe.displayName;
  assert.deepEqual(revealTold(s.w.campaignId, "Only wind crosses the snow."), []);
  assert.equal(s.shown(), false);
  assert.equal(revealTold(s.w.campaignId, `The ${name} tears free of the snow.`).length, 1);
  assert.equal(s.shown(), true);
});

finish();
