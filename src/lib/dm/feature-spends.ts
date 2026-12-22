// The spends of a limited-use feature whose payload the server resolves
// itself, beyond the effect kinds use_resource runs for every counter
// (src/lib/dm/resource-tools.ts): Channel Divinity's options, where the
// variant names which one, and Indomitable's reroll of the save just failed.
//
// Before this the counter was spent and the model was handed a sentence:
// Turn Undead told it to "apply the frightened condition", which skipped the
// saving throw the SRD gates it behind, and Indomitable told it to roll the
// save again by hand. Each spend here checks, charges the turn, spends the
// use and applies the result, in that order, so a refusal costs nothing.
//
// Called from the use_resource arm of src/lib/dm/mutations.ts before the
// generic path. Must not import mutations.ts (which imports it).
import { allocateSeq, type Campaign } from "@/lib/db/campaigns";
import { getBattleMapForEncounter, getTokenByRef } from "@/lib/db/battle-maps";
import { getDmTurn } from "@/lib/db/dm-turns";
import { getActiveEncounter, getEnemy, listEnemies, patchEnemyConditions } from "@/lib/db/encounters";
import { listRecentRolls } from "@/lib/db/rolls";
import { insertSheetAudit } from "@/lib/db/sheet-audit";
import { getSheetById, listSheets, patchSheet } from "@/lib/db/sheets";
import { publishPersisted } from "@/lib/events";
import { tilesApart } from "@/lib/dm/board-reach";

import { computeSheetDerived } from "@/lib/srd";
import { matchResource } from "@/lib/srd/class-resources";
import { classLevelOf, holdsFeature } from "@/lib/srd/trait-rules";
import { effectiveMaxHp, incapacitatedBy, removeConditions, type ConditionMetaMap } from "@/lib/dm/condition-logic";
import { rollFeatureSave } from "@/lib/dm/contest-roll";
import { healDeathHook } from "@/lib/dm/death";
import { applyEnemyDamage, publishEncounter } from "@/lib/dm/enemy-damage";
import { rollEnemySave, settleFailedSave } from "@/lib/dm/forced-save";
import { wallBetween } from "@/lib/dm/attack-spatial";
import { charmedBy } from "@/lib/dm/enemy-profile";
import { outOfReach } from "@/lib/dm/spell-planes";
import { rollCard, sheetAttacker } from "@/lib/dm/roll-card";
import { rollOn } from "@/lib/roll-labels";
import { dispelDarknessNear } from "@/lib/dm/zone-cast";
import { prepareResourceCharge, type ResourceCharge } from "@/lib/dm/resource-turn";
import { commandersStrike, commandersStrikeCharge, knowsManeuver, rally } from "@/lib/dm/maneuver-uses";
import type { ResourceAction } from "@/lib/srd/class-resources";
import { fieldedSheets } from "@/lib/dm/roster";
import { chooseFiendishResilience, stillnessOfMind } from "@/lib/dm/feature-hooks";

// Re-exported for the callers that reached it here first.
export { applyInitiativeRefills, darkOnesBlessing } from "@/lib/dm/feature-hooks";
import type { CharacterSheet, FullPatchSheetInput } from "@/lib/schemas/sheet";

type Ability = "str" | "dex" | "con" | "int" | "wis" | "cha";

// Destroy Undead's challenge rating threshold by cleric level (SRD 5.1).
export function destroyUndeadCr(clericLevel: number): number | null {
  if (clericLevel >= 17) return 4;
  if (clericLevel >= 14) return 3;
  if (clericLevel >= 11) return 2;
  if (clericLevel >= 8) return 1;
  if (clericLevel >= 5) return 0.5;
  return null;
}

// The condition a turned undead carries: it spends its turns moving away,
// takes no reactions, and may only Dash or try to escape. Taking damage ends
// it. Kept as its own name so a frightened from elsewhere is not confused
// with it.
export const TURNED = "turned";

const TURN_RANGE_FEET = 30;

function audit(
  campaign: Campaign,
  turnId: string,
  sheet: CharacterSheet,
  delta: Record<string, unknown>,
  reason: string,
  patch: Record<string, unknown>,
) {
  const entry = insertSheetAudit({
    campaignId: campaign.id,
    characterId: sheet.id,
    turnId,
    kind: "use_resource",
    delta,
    reason,
    seq: allocateSeq(campaign.id),
    before: sheet,
    patch,
  });
  publishPersisted(campaign.id, "sheet_audit", { entry, characterName: sheet.name });
}

function publishSheet(campaign: Campaign, sheetId: string) {
  const updated = patchSheet(sheetId, {});
  if (updated) {
    publishPersisted(campaign.id, "sheet_updated", { sheet: updated });
  }
}

// Whether two combatants are within `feet` of each other on the live board.
// With no board there is nothing to measure and the fiction decides.
function within(campaignId: string, fromRef: string, toRef: string, feet: number): boolean {
  const encounter = getActiveEncounter(campaignId);
  const map = encounter ? getBattleMapForEncounter(encounter.id) : null;
  if (!map) {
    return true;
  }
  const from = getTokenByRef(map.id, fromRef);
  const to = getTokenByRef(map.id, toRef);
  if (!from || !to) {
    return false;
  }
  return tilesApart(from, to) <= Math.floor(feet / 5);

}

// A use_resource call this module resolves, or null for the generic path.
export function featureVariantSpend(
  campaign: Campaign,
  turnId: string,
  sheet: CharacterSheet,
  resourceName: string,
  variant: string | undefined,
  targetId: string | undefined,
  reason: string,
): Record<string, unknown> | null {
  if (/^fiendish resilience\b/i.test(resourceName.trim())) {
    return chooseFiendishResilience(campaign, turnId, sheet, variant, reason);
  }
  if (/^stillness of mind\b/i.test(resourceName.trim())) {
    return stillnessOfMind(campaign, turnId, sheet, reason);
  }
  const def = matchResource(resourceName);
  const wanted = (variant ?? "").trim().toLowerCase();
  if (def?.id === "channel_divinity") {
    // The option may ride the resource's own name ("Channel Divinity:
    // Radiance of the Dawn") with no variant, as the generic path's cost
    // reads it (mutations.ts optionCost): left to that path, the use was
    // spent and nothing resolved.
    const option = `${wanted} ${resourceName.trim().toLowerCase()}`;
    if (/turn the unholy/.test(option)) {
      return spend(campaign, turnId, sheet, def.id, "action", reason, () =>
        turnUndead(campaign, turnId, sheet, { types: /undead|fiend/i, destroy: false, name: "Turn the Unholy" }),
      );
    }
    if (/radiance/.test(option)) {
      return spend(campaign, turnId, sheet, def.id, "action", reason, () => radianceOfTheDawn(campaign, turnId, sheet));
    }
    if (/turn|destroy undead/.test(option)) {
      return spend(campaign, turnId, sheet, def.id, "action", reason, () => turnUndead(campaign, turnId, sheet));
    }
    if (/sacred weapon/.test(option)) {
      return spend(campaign, turnId, sheet, def.id, "action", reason, () => sacredWeapon(sheet));
    }
    if (/preserve life/.test(option)) {
      return spend(campaign, turnId, sheet, def.id, "action", reason, () =>
        preserveLife(campaign, turnId, sheet, targetId, reason),
      );
    }
    return null;
  }
  // Rally and Commander's Strike (src/lib/dm/maneuver-uses.ts), known only.
  const maneuver = def?.id === "sub_superiority_dice" ? (/\brally\b/.test(wanted) ? "rally" : /commander'?s strike/.test(wanted.replace(/[’`]/g, "'")) ? "commander's strike" : null) : null;
  if (maneuver && !knowsManeuver(sheet, maneuver)) {
    return { error: `${sheet.name} does not know the ${maneuver === "rally" ? "Rally" : "Commander's Strike"} maneuver. Nothing was spent.` };
  }
  if (def?.id === "sub_superiority_dice" && /\brally\b/.test(wanted)) {
    return spend(campaign, turnId, sheet, def.id, "bonus", reason, () => rally(campaign, turnId, sheet, targetId));
  }
  if (def?.id === "sub_superiority_dice" && /commander'?s strike/.test(wanted.replace(/[’`]/g, "'"))) {
    return spend(campaign, turnId, sheet, def.id, (fresh) => commandersStrikeCharge(campaign, fresh, targetId), reason, () =>
      commandersStrike(campaign, sheet, targetId),
    );
  }
  if (def?.id === "eldritch_master") {
    return spend(campaign, turnId, sheet, def.id, "none", reason, () => eldritchMaster(sheet));
  }
  if (def?.id === "indomitable") {
    return spend(campaign, turnId, sheet, def.id, "none", reason, () => indomitable(campaign, sheet));
  }
  if (def?.id === "ki" && /diamond soul/.test(wanted)) {
    // Diamond Soul (monk 14): 1 ki rerolls a failed save, as Indomitable does.
    if (!holdsFeature(sheet, "diamond soul")) {
      return { error: `${sheet.name} does not have Diamond Soul.` };
    }
    return spend(campaign, turnId, sheet, def.id, "none", reason, () => indomitable(campaign, sheet));
  }
  if (def?.id === "ki" && /empty body/.test(wanted)) {
    // Empty Body (monk 18): 4 ki, an action, invisible for a minute and
    // resistant to all damage but force.
    if (!holdsFeature(sheet, "empty body")) {
      return { error: `${sheet.name} does not have Empty Body.` };
    }
    return spend(campaign, turnId, sheet, def.id, "action", reason, () => emptyBody(sheet), 4);
  }
  return null;
}

type Resolution = { error: string } | { result: Record<string, unknown>; patch?: FullPatchSheetInput };

// The shared order: the feature is held with a use left, the character can
// act, the turn is charged, the effect resolves, and only then the use is
// spent. A resolution that refuses costs nothing.
function spend(
  campaign: Campaign,
  turnId: string,
  stale: CharacterSheet,
  resourceId: string,
  // What the use costs of the turn, or a charge of its own (Commander's
  // Strike forgoes an attack as well as the bonus action).
  cost: ResourceAction | ((sheet: CharacterSheet) => ResourceCharge),
  reason: string,
  resolve: () => Resolution,
  amount = 1,
): Record<string, unknown> {
  const sheet = getSheetById(stale.id) ?? stale;
  const def = matchResource(resourceId)!;
  const state = sheet.resources?.[resourceId];
  if (!state) {
    return { error: `${sheet.name} has no ${def.displayName}.` };
  }
  if (state.max - state.used < amount) {
    return {
      error: `${sheet.name} has ${state.max - state.used}/${state.max} ${def.displayName} left and this takes ${amount}; it comes back on a ${def.recharge === "short" ? "short or long" : "long"} rest.`,
    };
  }
  if (sheet.deathSaves?.dead || sheet.currentHp <= 0) {
    return { error: `${sheet.name} is down and cannot use ${def.displayName}.` };
  }
  // An action or a bonus action needs someone able to take one; a reroll
  // (Indomitable) does not.
  const stoppedBy = cost !== "none" && cost !== "reaction" ? incapacitatedBy(sheet.conditions) : null;
  if (stoppedBy) {
    return { error: `${sheet.name} is ${stoppedBy} and cannot use ${def.displayName} until the condition ends.` };
  }
  const charge = typeof cost === "function" ? cost(sheet) : prepareResourceCharge(campaign, sheet, resourceId, cost);
  if ("error" in charge) {
    return charge;
  }
  const outcome = resolve();
  if ("error" in outcome) {
    return outcome;
  }
  const now = getSheetById(sheet.id) ?? sheet;
  const resources = {
    ...now.resources,
    [resourceId]: { max: state.max, used: state.used + amount },
  };
  const patch = { ...(outcome.patch ?? {}), resources };
  patchSheet(sheet.id, patch);
  audit(campaign, turnId, now, { resource: def.displayName, spent: amount }, reason, patch);
  publishSheet(campaign, sheet.id);
  return {
    ok: true,
    resource: def.displayName,
    spent: amount,
    left: `${state.max - state.used - amount}/${state.max}`,
    ...outcome.result,
    ...charge.commit(),
  };
}

// Turn Undead (cleric 2) and Destroy Undead (cleric 5): every undead within
// 30 feet makes a WIS save against the cleric's spell DC. A failure turns it
// for a minute, or destroys it outright at or under the Destroy Undead CR.
// Turn the Unholy (Oath of Devotion 3) is the same save against fiends and
// undead, at the paladin's DC, with nothing destroyed.
function turnUndead(
  campaign: Campaign,
  turnId: string,
  sheet: CharacterSheet,
  kind: { types: RegExp; destroy: boolean; name: string } = { types: /undead/i, destroy: true, name: "Turn Undead" },
): Resolution {
  const encounter = getActiveEncounter(campaign.id);
  if (!encounter) {
    return { error: `${kind.name} needs something to turn: start the encounter first.` };
  }
  const derived = computeSheetDerived(sheet);
  const dc = derived.spellSaveDc ?? 8 + derived.proficiencyBonus + Math.max(derived.abilityMods.wis, derived.abilityMods.cha);
  const destroyAt = kind.destroy ? destroyUndeadCr(classLevelOf(sheet, "cleric")) : null;
  const undead = listEnemies(encounter.id).filter(
    (enemy) =>
      enemy.status === "alive" &&
      kind.types.test(String(enemy.stats.type ?? "")) &&
      within(campaign.id, sheet.id, enemy.id, TURN_RANGE_FEET),
  );
  if (!undead.length) {
    return { error: `Nothing ${kind.name} affects is within ${TURN_RANGE_FEET} feet of ${sheet.name}; Channel Divinity was not spent.` };
  }
  const turn = getDmTurn(turnId);
  const sheets = listSheets(campaign.id);
  const byId = new Map(sheets.map((entry) => [entry.id, entry]));
  const outcomes: string[] = [];
  for (const enemy of undead) {
    // Turned: a legendary creature spends a resistance to stand its ground.
    const save = rollEnemySave(campaign.id, enemy, "wis", dc, { resist: true });
    if (save.success) {
      outcomes.push(`${enemy.displayName} resists (WIS ${save.total ?? "failed outright"} vs DC ${dc})${save.legendaryResistance ? " with Legendary Resistance" : ""}.`);
      continue;
    }
    const cr = Number(enemy.stats.cr ?? enemy.cr ?? 99);
    if (destroyAt !== null && cr <= destroyAt && turn) {
      applyEnemyDamage(campaign, turn, encounter, enemy, Math.max(1, enemy.currentHp), sheets, byId, undefined, {
        magical: true,
        creditTo: sheet.id,
      });
      outcomes.push(`${enemy.displayName} is destroyed (CR ${cr} at or under ${destroyAt}).`);
      continue;
    }
    const conditions = enemy.conditions.includes(TURNED) ? enemy.conditions : [...enemy.conditions, TURNED];
    const meta: ConditionMetaMap = {
      ...(enemy.conditionMeta as ConditionMetaMap),
      // Taking any damage ends it (SRD 5.1, Turn Undead): the damage path
      // clears it (src/lib/dm/spell-effects.ts spellEffectsOnEnemyDamage).
      [TURNED]: { rounds: 10, source: sheet.id, endsOnDamage: true },
    };
    patchEnemyConditions(enemy.id, conditions, meta);
    outcomes.push(`${enemy.displayName} is turned for a minute (WIS ${save.total ?? "failed"} vs DC ${dc}).`);
  }
  publishEncounter(campaign.id);
  return {
    result: {
      turnUndead: outcomes,
      note: "A turned undead spends its turns moving as far from the cleric as it can, takes no reactions, and may only Dash or try to escape; taking any damage ends it. Narrate these results; do not set frightened by hand.",
    },
  };
}

// Radiance of the Dawn (Light domain, cleric 2), SRD 5.1: as an action the
// cleric's holy symbol flares. Any magical darkness within 30 feet is
// dispelled, and each hostile creature within 30 feet makes a CON save
// against the cleric's spell DC, taking 2d10 + the cleric level in radiant
// damage on a failure and half on a success. A creature behind total cover
// from the cleric is not affected. One roll lands on everything it catches,
// as an area's does (src/lib/dm/aoe-damage.ts).
//
// Before this the use was spent on the generic path, which took the action
// too, and the model was left to deal the damage: it sent the burst through
// aoe_damage as a spell the cleric does not hold, or spent the option again
// with the action already gone, and was refused either way. The Channel
// Divinity use was gone and nobody was burned (Deicide, Vorelion's arena,
// Dec 2026).
const RADIANCE_RANGE_FEET = 30;

function radianceOfTheDawn(campaign: Campaign, turnId: string, sheet: CharacterSheet): Resolution {
  const light =
    holdsFeature(sheet, "channel divinity: radiance of the dawn", "radiance of the dawn") ||
    [sheet.subclass, ...(sheet.classes ?? []).map((entry) => entry.subclass ?? "")].some((name) => /\blight\b/i.test(name ?? ""));
  if (!light) {
    return { error: `${sheet.name} does not have Radiance of the Dawn (a Light domain cleric's Channel Divinity). Nothing was spent.` };
  }
  const encounter = getActiveEncounter(campaign.id);
  const turn = getDmTurn(turnId);
  if (!encounter || !turn) {
    return { error: "Radiance of the Dawn needs something to strike: start the encounter first. Channel Divinity was not spent." };
  }
  const derived = computeSheetDerived(sheet);
  const dc = derived.spellSaveDc ?? 8 + derived.proficiencyBonus + derived.abilityMods.wis;
  const clericLevel = classLevelOf(sheet, "cleric") || sheet.level;
  const caught = listEnemies(encounter.id).filter(
    (enemy) =>
      enemy.status === "alive" &&
      !outOfReach({ name: enemy.displayName, conditions: enemy.conditions }) &&
      // SRD 5.1, Charmed: no harmful magic at the charmer.
      !charmedBy(sheet.conditions, sheet.conditionMeta as ConditionMetaMap, enemy.id) &&
      within(campaign.id, sheet.id, enemy.id, RADIANCE_RANGE_FEET) &&
      !wallBetween(encounter.id, sheet.id, enemy.id),
  );
  const dispelled = dispelDarknessNear(campaign, sheet.id, RADIANCE_RANGE_FEET);
  if (!caught.length && !dispelled.length) {
    return {
      error: `No hostile creature is within ${RADIANCE_RANGE_FEET} feet of ${sheet.name} with a clear line to them, and no magical darkness is that close. Channel Divinity was not spent.`,
    };
  }
  const outcomes: string[] = [];
  let encounterOver: Record<string, unknown> = {};
  if (caught.length) {
    const sheets = listSheets(campaign.id);
    const byId = new Map(sheets.map((entry) => [entry.id, entry]));
    const roll = rollCard(
      campaign,
      turn,
      null,
      "damage",
      rollOn("Radiance of the Dawn (radiant)", caught.map((enemy) => enemy.displayName)),
      `2d10+${clericLevel}`,
      sheetAttacker(sheet),
    );
    const full = Math.max(1, roll.total);
    for (const stale of caught) {
      const enemy = getEnemy(stale.id) ?? stale;
      if (enemy.status !== "alive") {
        continue;
      }
      const save = rollEnemySave(campaign.id, enemy, "con", dc, {
        magical: true,
        record: { turn, detail: `${enemy.displayName}: CON save against Radiance of the Dawn` },
      });
      const amount = save.success ? Math.floor(full / 2) : full;
      const verdict = save.success ? "saves" : "fails";
      const hpBefore = enemy.currentHp;
      const applied: Record<string, unknown> = amount > 0
        ? applyEnemyDamage(campaign, turn, encounter, enemy, amount, sheets, byId, "radiant", { magical: true, creditTo: sheet.id })
        : {};
      const after = getEnemy(enemy.id);
      const taken = Math.max(0, hpBefore - (after?.currentHp ?? hpBefore));
      const fate = applied.dead ? ", and is slain" : applied.down ? ", and falls" : "";
      outcomes.push(
        `${enemy.displayName} ${verdict} (CON ${save.total ?? "failed outright"} vs DC ${dc}) and takes ${taken} radiant${fate}.${applied.damageNote ? ` ${String(applied.damageNote)}` : ""}`,
      );
      // What a failed save cost, so legendary_resist can settle it as a
      // success: half the damage back (src/lib/dm/legendary-tools.ts).
      if (!save.success) {
        settleFailedSave(campaign.id, enemy.id, { refund: taken - Math.floor(taken / 2) });
      }
      if (applied.encounterOver) {
        encounterOver = {
          encounterOver: true,
          outcome: applied.outcome,
          ...(applied.xpAwarded ? { xpAwarded: applied.xpAwarded } : {}),
        };
      }
    }
    publishEncounter(campaign.id);
  }
  return {
    result: {
      radianceOfTheDawn: outcomes,
      ...(caught.length ? { damage: `2d10+${clericLevel} radiant, half on a CON save (DC ${dc})` } : {}),
      ...(dispelled.length ? { darknessDispelled: dispelled } : {}),
      ...encounterOver,
      note: "The server rolled every save and dealt the damage; Channel Divinity and the action are spent. Narrate these results; do not call aoe_damage or apply_damage for it.",
    },
  };
}

// Eldritch Master (warlock 20): every expended Pact Magic slot back. A
// multiclass sheet keeps its pact slots apart (spellcasting.pact); a
// warlock's own slots are the pact slots.
function eldritchMaster(sheet: CharacterSheet): Resolution {
  const casting = sheet.spellcasting;
  if (!casting) {
    return { error: `${sheet.name} has no Pact Magic slots to restore.` };
  }
  if (casting.pact) {
    return {
      patch: { spellcasting: { ...casting, pact: { ...casting.pact, used: 0 } } },
      result: { restored: "every Pact Magic slot" },
    };
  }
  const slots = Object.fromEntries(
    Object.entries(casting.slots).map(([level, slot]) => [level, { max: slot.max, used: 0 }]),
  );
  return { patch: { spellcasting: { ...casting, slots } }, result: { restored: "every Pact Magic slot" } };
}

// Empty Body (monk 18): invisible and resistant to all damage but force for
// a minute (the "empty body" row in condition-effects.ts).
function emptyBody(sheet: CharacterSheet): Resolution {
  const held = sheet.conditions.filter((entry) => !["invisible", "empty body"].includes(entry.toLowerCase()));
  return {
    patch: {
      conditions: [...held, "invisible", "empty body"],
      conditionMeta: { ...sheet.conditionMeta, invisible: { rounds: 10 }, "empty body": { rounds: 10 } },
    },
    result: { applied: "invisible and resistant to all damage except force, for a minute" },
  };
}

// Sacred Weapon (Oath of Devotion 3): the paladin's Charisma modifier (at
// least +1) on weapon attack rolls for a minute. The bonus rides the
// condition's name, which the attack engine reads (condition-effects.ts).
function sacredWeapon(sheet: CharacterSheet): Resolution {
  const bonus = Math.max(1, computeSheetDerived(sheet).abilityMods.cha);
  const condition = `sacred weapon (+${bonus})`;
  const held = sheet.conditions.filter((entry) => !/^sacred weapon/i.test(entry));
  return {
    patch: {
      conditions: [...held, condition],
      conditionMeta: { ...sheet.conditionMeta, [condition]: { rounds: 10 } },
    },
    result: { applied: `${condition} for 10 rounds: +${bonus} to weapon attack rolls, and the weapon sheds bright light.` },
  };
}

// Preserve Life (Life Domain 2): up to five times the cleric level in hit
// points, split among creatures within 30 feet, none above half its maximum.
// The named target first; the rest goes to the most hurt allies in reach.
function preserveLife(
  campaign: Campaign,
  turnId: string,
  sheet: CharacterSheet,
  targetId: string | undefined,
  reason: string,
): Resolution {
  let pool = 5 * Math.max(1, classLevelOf(sheet, "cleric"));
  const party = fieldedSheets(campaign, listSheets(campaign.id))
    .map((entry) => getSheetById(entry.id) ?? entry)
    .filter((entry) => !entry.deathSaves?.dead && within(campaign.id, sheet.id, entry.id, 30));
  const room = (entry: CharacterSheet) =>
    Math.max(0, Math.floor(effectiveMaxHp(entry) / 2) - entry.currentHp);
  const ordered = [
    ...party.filter((entry) => entry.id === targetId),
    ...party.filter((entry) => entry.id !== targetId).sort((a, b) => a.currentHp - b.currentHp),
  ].filter((entry) => room(entry) > 0);
  if (!ordered.length) {
    return { error: "Preserve Life heals only creatures below half their hit points, and nobody in reach is. Channel Divinity was not spent." };
  }
  const healed: string[] = [];
  for (const target of ordered) {
    if (pool <= 0) {
      break;
    }
    const amount = Math.min(pool, room(target));
    pool -= amount;
    const currentHp = target.currentHp + amount;
    patchSheet(target.id, { currentHp });
    audit(campaign, turnId, target, { healed: amount, by: "Preserve Life" }, reason, { currentHp });
    healDeathHook(campaign, turnId, target);
    publishSheet(campaign, target.id);
    healed.push(`${target.name} +${amount} (${currentHp}/${effectiveMaxHp(target)})`);
  }
  return { result: { healed } };
}

// Indomitable (fighter 9): the save the fighter last failed is rolled again,
// and the new roll stands. On a success, the conditions that failure put on
// them (those that end on that same save) come off.
function indomitable(campaign: Campaign, sheet: CharacterSheet): Resolution {
  const failed = listRecentRolls(campaign.id, 60).find(
    (roll) =>
      roll.characterId === sheet.id &&
      roll.kind === "saving_throw" &&
      roll.dc !== null &&
      roll.total < roll.dc,
  );
  const ability = failed
    ? ((/\b(str|dex|con|int|wis|cha)\b/i.exec(failed.detail)?.[1] ?? "").toLowerCase() as Ability | "")
    : "";
  if (!failed || !ability) {
    return { error: `${sheet.name} has no failed saving throw to reroll; Indomitable was not spent.` };
  }
  const dc = failed.dc!;
  const against = /\bvs\.? (.+)$/i.exec(failed.detail)?.[1];
  const save = rollFeatureSave(campaign, sheet, ability, dc, "Indomitable reroll", against);
  if (!save.success) {
    return { result: { indomitable: `The reroll fails too (${ability.toUpperCase()} ${save.total ?? "failed"} vs DC ${dc}); the failure stands.` } };
  }
  const now = getSheetById(sheet.id) ?? sheet;
  const meta = now.conditionMeta as ConditionMetaMap;
  const lifted = now.conditions.filter((name) => {
    const ends = meta[name]?.saveEnds;
    return ends && ends.ability === ability && ends.dc === dc;
  });
  const cleared = removeConditions(now.conditions, now.conditionMeta, lifted);
  return {
    patch: lifted.length ? { conditions: cleared.conditions, conditionMeta: cleared.meta } : {},
    result: {
      indomitable: `The reroll succeeds (${ability.toUpperCase()} ${save.total} vs DC ${dc})${
        lifted.length ? `: ${lifted.join(", ")} no longer holds them` : ""
      }.`,
    },
  };
}
