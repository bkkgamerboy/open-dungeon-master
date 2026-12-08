import { allocateSeq, type Campaign } from "@/lib/db/campaigns";
import type { EncounterEnemy } from "@/lib/db/encounters";
import { insertRoll } from "@/lib/db/rolls";
import { getSheetById } from "@/lib/db/sheets";
import { d20Expression, rollExpression } from "@/lib/dice";
import { publishWithSeq } from "@/lib/events";
import { watchfulPassivePerception } from "@/lib/bestiary/statblock";
import { passiveScore } from "@/lib/dm/check-tools";
import { applyInitiativeRefills } from "@/lib/dm/feature-spends";
import { rollExtrasFor, spendRollCarriers } from "@/lib/dm/forced-save";
import { resolveRollExpression, type RollArgs } from "@/lib/dm/rolls";
import { hardToPerceiveBy } from "@/lib/srd/item-check-riders";
import type { CharacterSheet } from "@/lib/schemas/sheet";
import { dmRoll } from "@/lib/dm/roll-card";

// What happens as a fight opens (SRD 5.1, Combat Step by Step): who is
// surprised, decided by the hiders' Stealth against each opponent's passive
// Perception, and the initiative rolls of every character the server rolls
// for. Split from encounter-tools.ts, which calls it; it must not import
// encounter-tools (the initiative totals go back through a callback).

const hasAlert = (sheet: CharacterSheet) =>
  (sheet.feats ?? []).some((feat) => /^alert\b/i.test(feat.trim()));

// A creature's Stealth: its block's skill, else its Dexterity.
function enemyStealth(enemy: EncounterEnemy): number {
  const skill = enemy.stats.skills?.stealth;
  return typeof skill === "number" && Number.isFinite(skill) ? skill : enemy.stats.dexMod;
}

function publish(campaign: Campaign, roll: ReturnType<typeof insertRoll>) {
  publishWithSeq(campaign.id, allocateSeq(campaign.id), "roll_result", { roll, source: "digital" });
}

// Enemies asleep when the party attacks them (build 38): the DM names them,
// by name or by monster, and they are caught off guard whatever an ambush
// roll decides for the rest. A sleeper does not notice a threat, which is
// all surprise is (SRD 5.1, Surprise). Those awake beside them are not.
export function sleepersAmong(
  asleep: string[],
  enemies: Pick<EncounterEnemy, "id" | "displayName" | "slug">[],
): { ids: string[]; lines: string[] } {
  const words = (text: string) => text.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  const ids = new Set<string>();
  const unknown: string[] = [];
  for (const raw of asleep) {
    const needle = words(raw);
    if (!needle) {
      continue;
    }
    const found = enemies.filter((enemy) => {
      const name = words(enemy.displayName);
      const monster = words(enemy.slug);
      return name === needle || monster === needle || name.includes(needle) || monster.includes(needle) ||
        // "Ssethra" for "Ssethra the Time-Coiled", "the naga" for "Spirit Naga"
        needle.split(" ").filter((word) => word.length > 3 && word !== "the").some((word) =>
          name.split(" ").includes(word) || monster.split(" ").includes(word));
    });
    if (found.length) {
      found.forEach((enemy) => ids.add(enemy.id));
    } else {
      unknown.push(raw);
    }
  }
  const sleepers = enemies.filter((enemy) => ids.has(enemy.id)).map((enemy) => enemy.displayName);
  const lines = [
    ...(sleepers.length
      ? [`${sleepers.join(", ")} ${sleepers.length === 1 ? "is" : "are"} asleep and surprised.`]
      : []),
    ...(unknown.length ? [`No enemy in this fight answers to ${unknown.map((name) => `"${name}"`).join(", ")}; nobody else was put to sleep.`] : []),
  ];
  return { ids: [...ids], lines };
}

// stealthById: each party hider's Stealth total, for who opens the fight
// hidden (ambushersHidden below). Only a party ambush fills it, and with it
// cloakedIds: the hiders the enemies perceive at disadvantage (Cloak of
// Elvenkind), whose watchers' passive Perception is 5 lower.
export type Ambush = {
  surprisedIds: string[];
  lines: string[];
  stealthById?: Map<string, number>;
  cloakedIds?: string[];
};

// The characters a party ambush names as lying in wait (build 41): by id,
// by name, or by the first word of a name ("Swift" for Swift Hand). Played
// for real: Swift crept up alone while the others hung back, and the server
// rolled the whole party's Stealth and kept the lowest, so Bruce's chain
// mail gave away an ambush he was never part of.
export function hidersAmong(
  names: readonly string[],
  sheets: readonly CharacterSheet[],
): { sheets: CharacterSheet[]; lines: string[] } {
  const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const found: CharacterSheet[] = [];
  const missed: string[] = [];
  for (const raw of names) {
    const name = norm(raw);
    if (!name) {
      continue;
    }
    const match =
      sheets.find((sheet) => sheet.id === raw.trim()) ??
      sheets.find((sheet) => norm(sheet.name) === name) ??
      sheets.find((sheet) => norm(sheet.name).split(" ")[0] === name) ??
      sheets.find((sheet) => norm(sheet.name).startsWith(`${name} `));
    if (!match) {
      missed.push(raw.trim());
    } else if (!found.some((sheet) => sheet.id === match.id)) {
      found.push(match);
    }
  }
  return {
    sheets: found,
    lines: missed.length
      ? [`No one in the party is called ${missed.map((name) => `"${name}"`).join(" or ")}, so they hid with no one.`]
      : [],
  };
}

// Who opens the fight hidden after a party ambush (build 41): every hider
// whose own Stealth meets the sharpest passive Perception among the enemies
// awake to look (asleep ones see nothing), as the Hide action reads it
// (src/lib/dm/combat-actions.ts). A hider the enemies spot gives only
// themselves away: one creature noticing the fighter is not surprised, but
// the rogue it never saw is still unseen (SRD 5.1, Unseen Attackers), so
// their first attack has advantage and shows where they are. With no enemy
// awake, every hider is unseen. A hider in a Cloak of Elvenkind (cloakedIds)
// is measured against passive scores 5 lower.
export function ambushersHidden(
  stealthById: ReadonlyMap<string, number>,
  enemies: readonly Pick<EncounterEnemy, "id" | "status" | "stats">[],
  asleepIds: readonly string[],
  cloakedIds: readonly string[] = [],
): string[] {
  const watchers = enemies.filter((enemy) => enemy.status === "alive" && !asleepIds.includes(enemy.id));
  const sharpestAgainst = (id: string) =>
    watchers.reduce(
      (best, enemy) => Math.max(best, watchfulPassivePerception(enemy.stats, { hardToPerceive: cloakedIds.includes(id) })),
      0,
    );
  return [...stealthById].filter(([id, total]) => total > 0 && total >= sharpestAgainst(id)).map(([id]) => id);
}

// The side lying in wait rolls Stealth, each creature once; every opponent
// whose passive Perception is below all of them notices no threat and is
// surprised (a Stealth total that meets the passive score stays hidden, as
// the Hide action reads it). A character with the Alert feat, conscious,
// is never surprised.
export function decideAmbush(
  campaign: Campaign,
  hiders: "enemies" | "party",
  enemies: EncounterEnemy[],
  sheets: CharacterSheet[],
  // For a party ambush, the characters actually lying in wait (hidersAmong).
  // None named: the whole party hides, as before build 41.
  lurkers?: CharacterSheet[],
): Ambush {
  const stealth: number[] = [];
  if (hiders === "enemies") {
    for (const enemy of enemies) {
      const outcome = dmRoll(campaign.id, null, "skill_check", `${enemy.displayName}: stealth, lying in wait`, d20Expression(enemyStealth(enemy)));
      stealth.push(outcome.total);
    }
    const lowest = Math.min(...stealth);
    const surprised = sheets.filter((stale) => {
      const sheet = getSheetById(stale.id) ?? stale;
      if (hasAlert(sheet) && sheet.currentHp > 0) {
        return false;
      }
      return lowest >= passiveScore(campaign, sheet, "perception");
    });
    return {
      surprisedIds: surprised.map((sheet) => sheet.id),
      lines: [
        `The enemies' Stealth: ${stealth.join(", ")}.`,
        surprised.length
          ? `${surprised.map((sheet) => sheet.name).join(", ")} ${surprised.length === 1 ? "notices" : "notice"} nothing and ${surprised.length === 1 ? "is" : "are"} surprised.`
          : "Everyone in the party notices the ambush in time.",
      ],
    };
  }
  const hiding = lurkers?.length ? lurkers : sheets;
  const stealthById = new Map<string, number>();
  for (const stale of hiding) {
    const sheet = getSheetById(stale.id) ?? stale;
    const resolved = resolveRollExpression(
      { kind: "skill_check", skill: "stealth", characterId: sheet.id } as RollArgs,
      sheet,
      rollExtrasFor(campaign, sheet, "skill_check"),
    );
    if ("error" in resolved || "autoFail" in resolved) {
      // A character who cannot hide gives the ambush away.
      stealth.push(0);
      stealthById.set(sheet.id, 0);
      continue;
    }
    spendRollCarriers(campaign.id, sheet.id, resolved.spendInspiration);
    const outcome = rollExpression(resolved.expression);
    publish(
      campaign,
      insertRoll({
        campaignId: campaign.id,
        characterId: sheet.id,
        requestedBy: "dm",
        kind: "skill_check",
        detail: "stealth, lying in wait",
        result: outcome,
      }),
    );
    stealth.push(outcome.total);
    stealthById.set(sheet.id, outcome.total);
  }
  // A Cloak of Elvenkind puts the enemies' Perception against its wearer at
  // disadvantage: 5 off their passive score against that hider alone
  // (item-check-riders.ts).
  const cloaked = hiding
    .map((stale) => {
      const sheet = getSheetById(stale.id) ?? stale;
      return { sheet, cloak: hardToPerceiveBy(sheet.equipment) };
    })
    .filter((entry): entry is { sheet: CharacterSheet; cloak: string } => entry.cloak !== null);
  const cloakedIds = cloaked.map((entry) => entry.sheet.id);
  // An enemy is surprised when no hider gives the ambush away: every one of
  // them meets its passive Perception, read against that hider (a Keen
  // sense sharpens the watch: +5, cancelled by a cloak; statblock.ts
  // watchfulPassivePerception). A hider who could not hide gives it away.
  const surprised = enemies.filter(
    (enemy) =>
      stealthById.size > 0 &&
      [...stealthById].every(
        ([id, total]) =>
          total > 0 && total >= watchfulPassivePerception(enemy.stats, { hardToPerceive: cloakedIds.includes(id) }),
      ),
  );
  const stayedBack = sheets.filter((sheet) => !hiding.some((hider) => hider.id === sheet.id));
  return {
    surprisedIds: surprised.map((enemy) => enemy.id),
    stealthById,
    ...(cloakedIds.length ? { cloakedIds } : {}),
    lines: [
      stayedBack.length
        ? `Lying in wait: ${hiding.map((sheet) => `${sheet.name} (Stealth ${stealthById.get(sheet.id) ?? 0})`).join(", ")}; ${stayedBack.map((sheet) => sheet.name).join(", ")} stayed back and did not roll.`
        : `The party's Stealth: ${stealth.join(", ")}.`,
      ...cloaked.map(
        ({ sheet, cloak }) => `${sheet.name}'s ${cloak}: the enemies' passive Perception against ${sheet.name} is 5 lower (a Keen sense's advantage cancels it).`,
      ),
      surprised.length
        ? `${surprised.map((enemy) => enemy.displayName).join(", ")} ${surprised.length === 1 ? "is" : "are"} caught unaware and surprised.`
        : "The enemies spot the ambush in time; nobody is surprised.",
    ],
  };
}

// Initiative for every character whose dice the server rolls (a player who
// holds their own rolls is left to request_roll), rolled as request_roll
// would roll it: effects, Alert, Feral Instinct, the dice card, and the
// uses a roll of initiative gives back. `record` files each total with the
// fight and returns its note.
export function rollOpeningInitiative(
  campaign: Campaign,
  sheets: CharacterSheet[],
  heldUserIds: Set<string>,
  record: (characterId: string, total: number) => string | null,
): { rolled: string[]; waiting: CharacterSheet[]; note: string | null } {
  const rolled: string[] = [];
  const waiting: CharacterSheet[] = [];
  let note: string | null = null;
  for (const stale of sheets) {
    const sheet = getSheetById(stale.id) ?? stale;
    if (heldUserIds.has(sheet.userId) || sheet.deathSaves?.dead) {
      waiting.push(sheet);
      continue;
    }
    const resolved = resolveRollExpression(
      { kind: "initiative", characterId: sheet.id } as RollArgs,
      sheet,
      rollExtrasFor(campaign, sheet, "initiative"),
    );
    if ("error" in resolved || "autoFail" in resolved) {
      waiting.push(sheet);
      continue;
    }
    spendRollCarriers(campaign.id, sheet.id, resolved.spendInspiration);
    const outcome = rollExpression(resolved.expression);
    const roll = insertRoll({
      campaignId: campaign.id,
      characterId: sheet.id,
      requestedBy: "dm",
      kind: "initiative",
      detail: resolved.detail,
      result: outcome,
    });
    publish(campaign, roll);
    note = record(sheet.id, roll.total) ?? note;
    applyInitiativeRefills(campaign, sheet.id);
    rolled.push(`${sheet.name} ${roll.total}`);
  }
  return { rolled, waiting, note };
}
