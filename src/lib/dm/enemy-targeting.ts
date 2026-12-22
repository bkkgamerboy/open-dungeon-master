// Who an enemy may pick, beyond whether its blow can land. The server holds
// the AI DM to three rules a fair table plays by, because a line in the
// prompt alone was read past in play:
//   - a hero down at 0 hit points is left alone while another one stands
//     (an area that catches them still does);
//   - a hero nobody can see is not singled out while another is in view;
//   - the whole pack does not fall on one hero while it could reach others.
// A person running the monsters is not held to any of these.
//
// And one rule of the board for everyone: a hero in the air is out of reach
// of a creature on the ground whose blows go only 5 feet. The board keeps no
// altitude, so being aloft is the whole of it. Must not import
// encounter-tools or enemy-attack (both call in here).

import { getBattleMapForEncounter, getTokenByRef, listTokens, setTokenMovement } from "@/lib/db/battle-maps";
import type { Campaign } from "@/lib/db/campaigns";
import type { DmTurn } from "@/lib/db/dm-turns";
import { getEnemy, listEnemies, type Encounter, type EncounterEnemy } from "@/lib/db/encounters";
import { getSheetById, listSheets } from "@/lib/db/sheets";
import { publishEphemeral } from "@/lib/events";
import { synthesizeStats } from "@/lib/bestiary/synthesize";
import { footprintForSize } from "@/lib/battlemap/footprint";
import { hasLineOfSight } from "@/lib/battlemap/los";
import { findPath } from "@/lib/battlemap/movement";
import { flyingSpeedOf } from "@/lib/battlemap/types";
import { occupiedTiles } from "@/lib/battlemap/view";
import { enemySenses } from "@/lib/dm/attack-light";
import { nearestSquares, tilesApart } from "@/lib/dm/board-reach";
import { isIncapacitated } from "@/lib/dm/condition-logic";
import { enemyAttackProfile, type EnemyAttackProfile } from "@/lib/dm/enemy-profile";
import { enemySpeedTiles } from "@/lib/dm/enemy-speed";
import { fieldedSheets } from "@/lib/dm/roster";
import { conditionSeesInvisible } from "@/lib/srd/condition-effect-queries";
import type { CharacterSheet } from "@/lib/schemas/sheet";

const lowered = (conditions: string[]) => conditions.map((entry) => entry.trim().toLowerCase());
const SPELL_FLIGHT = /^flying\b|^fly \(spell\)$/i;
const flightCondition = (sheet: Pick<CharacterSheet, "conditions">) =>
  sheet.conditions.some((entry) => SPELL_FLIGHT.test(entry.trim()));

const canStand = (sheet: CharacterSheet) => sheet.currentHp > 0 && !sheet.deathSaves?.dead;

// ---- in the air ----

// A hero in the air, up and able to stay there.
export function heroAloft(encounterId: string, characterId: string): boolean {
  const map = getBattleMapForEncounter(encounterId);
  const token = map ? getTokenByRef(map.id, characterId) : null;
  const sheet = getSheetById(characterId);
  return Boolean(
    token?.movement === "fly" && sheet && canStand(sheet) && !isIncapacitated(sheet.conditions) &&
      !lowered(sheet.conditions).includes("prone"),
  );
}

export const enemyFlies = (enemy: Pick<EncounterEnemy, "stats">) =>
  flyingSpeedOf({ speedText: String(enemy.stats.speed ?? "") }) !== null;

// Whether an enemy on the ground, striking at this reach, falls short of a
// hero overhead. A reach of 10 feet or more still gets there.
export function overhead(encounterId: string, enemy: Pick<EncounterEnemy, "stats">, characterId: string, reachTiles: number): boolean {
  return reachTiles < 2 && !enemyFlies(enemy) && heroAloft(encounterId, characterId);
}

// An attack as it can be made on a hero overhead: its melee side is gone.
export function groundedProfile(profile: EnemyAttackProfile): EnemyAttackProfile {
  return profile.melee && profile.reachTiles < 2 ? { ...profile, melee: false, reachTiles: 0 } : profile;
}

// The Fly spell (or a potion of it) takes its creature off the ground as it
// lands on them, and again as each of their turns starts. Returns the names.
export function liftTheFlying(campaign: Campaign, encounterId: string, only: string[]): string[] {
  const map = getBattleMapForEncounter(encounterId);
  if (!map) {
    return [];
  }
  const names: string[] = [];
  for (const token of listTokens(map.id)) {
    if (token.kind !== "pc" || token.movement !== "walk" || !only.includes(token.refId)) {
      continue;
    }
    const sheet = getSheetById(token.refId);
    if (
      !sheet || !flightCondition(sheet) || !canStand(sheet) || isIncapacitated(sheet.conditions) ||
      lowered(sheet.conditions).some((entry) => entry === "prone" || entry === "grappled" || entry === "restrained")
    ) {
      continue;
    }
    setTokenMovement(token.id, "fly");
    names.push(token.name);
  }
  if (names.length) {
    publishEphemeral(campaign.id, "battle_map_updated", {});
  }
  return names;
}

// Who on the sheets already has a flight running, asked before a spell lands.
export function flyingHeroIds(campaignId: string): string[] {
  return listSheets(campaignId).filter(flightCondition).map((sheet) => sheet.id);
}

// A hero in the air who strikes a creature on the ground with a 5-foot
// weapon comes down to do it, and can be struck back until they take off.
export function swoopToStrike(campaign: Campaign, encounterId: string, characterId: string, enemyId: string, reachTiles: number): string | null {
  const enemy = getEnemy(enemyId);
  const map = getBattleMapForEncounter(encounterId);
  const token = map ? getTokenByRef(map.id, characterId) : null;
  if (!enemy || !token || reachTiles >= 2 || enemyFlies(enemy) || !heroAloft(encounterId, characterId)) {
    return null;
  }
  setTokenMovement(token.id, "walk");
  publishEphemeral(campaign.id, "battle_map_updated", {});
  return `${token.name} swoops down to strike, and is within reach of enemies on the ground until they fly up again`;
}

// ---- in view ----

// Whether this enemy has lost sight of a hero: hidden, or invisible to a
// creature with nothing that sees the invisible.
export function heroUnseenBy(encounterId: string, enemy: EncounterEnemy, sheet: CharacterSheet): boolean {
  const conditions = lowered(sheet.conditions);
  const hidden = conditions.includes("hidden");
  const invisible = conditions.includes("invisible") && !conditions.some((entry) => entry.startsWith("faerie fire"));
  if (!hidden && !invisible) {
    return false;
  }
  const map = getBattleMapForEncounter(encounterId);
  const from = map ? getTokenByRef(map.id, enemy.id) : null;
  const to = map ? getTokenByRef(map.id, sheet.id) : null;
  const apart = from && to ? tilesApart(from, to) : Number.MAX_SAFE_INTEGER;
  const senses = enemySenses(enemy);
  if (apart <= senses.blindsight) {
    return false;
  }
  return hidden || !(conditionSeesInvisible(enemy.conditions) || apart <= senses.truesight);
}

// ---- the choice ----

// How many enemies may go for one hero in a round while others are there to
// be fought: two, and more as the crowd outgrows the party.
export function focusLimit(enemies: number, heroes: number): number {
  return Math.max(2, Math.ceil(enemies / Math.max(1, heroes)) + 1);
}

// Whether this enemy could strike this hero this turn: a shot in range with
// a clear line, or a walk that ends beside them.
function couldStrike(encounterId: string, enemy: EncounterEnemy, sheet: CharacterSheet): boolean {
  const map = getBattleMapForEncounter(encounterId);
  const from = map ? getTokenByRef(map.id, enemy.id) : null;
  const to = map ? getTokenByRef(map.id, sheet.id) : null;
  if (!map || !from || !to) {
    return !map;
  }
  const attacks = enemy.stats.attacks.length ? enemy.stats.attacks : synthesizeStats(enemy.cr).attacks;
  const air = !enemyFlies(enemy) && heroAloft(encounterId, sheet.id);
  const profiles = attacks.map((attack) => {
    const profile = enemyAttackProfile(attack, enemy.stats.traits ?? []);
    return air ? groundedProfile(profile) : profile;
  });
  const apart = tilesApart(from, to);
  const line = nearestSquares(from, to);
  const clear = hasLineOfSight(map.terrain, map.width, map.height, line.from.x, line.from.y, line.to.x, line.to.y);
  if (clear && profiles.some((profile) => profile.ranged && apart <= profile.longRangeTiles)) {
    return true;
  }
  const reach = Math.max(0, ...profiles.filter((profile) => profile.melee).map((profile) => profile.reachTiles));
  if (!reach) {
    return false;
  }
  if (apart <= reach && (apart <= 1 || clear)) {
    return true;
  }
  const budget = Math.max(0, enemySpeedTiles(enemy) - from.movedThisRound);
  if (apart > budget + reach) {
    return false;
  }
  const path = findPath(map.terrain, map.width, map.height, occupiedTiles(map, listTokens(map.id), from), from, to, footprintForSize(enemy.stats.size), enemyFlies(enemy));
  return Boolean(path && path.length - reach <= budget);
}

const joined = (sheets: CharacterSheet[]) => sheets.map((sheet) => `${sheet.name} (${sheet.id})`).join(", ");

// The heroes standing in this fight, read fresh, on the board when there is one.
function standingHeroes(campaign: Campaign, encounterId: string): CharacterSheet[] {
  const map = getBattleMapForEncounter(encounterId);
  return fieldedSheets(campaign).filter((sheet) => canStand(sheet) && (!map || getTokenByRef(map.id, sheet.id) !== null));
}

// Why the AI's enemy may not pick this hero, naming who it may, or null.
// Nothing is spent by asking.
export function targetProblem(
  campaign: Campaign,
  turn: Pick<DmTurn, "actor">,
  encounter: Encounter,
  enemy: EncounterEnemy,
  target: CharacterSheet,
  kind: "attack" | "spell",
): string | null {
  if (turn.actor !== "ai") {
    return null;
  }
  const others = standingHeroes(campaign, encounter.id).filter((sheet) => sheet.id !== target.id);
  if (!others.length) {
    return null;
  }
  if (!canStand(target)) {
    return `${target.name} is down at 0 hit points, and enemies leave the fallen alone while anyone else stands. ${enemy.displayName} turns on someone standing: ${joined(others)}. If it can reach none of them, it moves toward one or takes another action. Nothing was spent.`;
  }
  const inView = others.filter((sheet) => !heroUnseenBy(encounter.id, enemy, sheet));
  if (inView.length && heroUnseenBy(encounter.id, enemy, target)) {
    return `${enemy.displayName} cannot see ${target.name}, so it cannot single them out while others are in view: ${joined(inView)}. If it can reach none of them, it searches, moves or takes another action. Nothing was spent.`;
  }
  if (kind === "spell") {
    return null;
  }
  const pairs = encounter.targets.round === encounter.round ? encounter.targets.pairs : {};
  if ((pairs[enemy.id] ?? []).includes(target.id)) {
    // Already fighting them this round (a legendary action, a second attack).
    return null;
  }
  const alive = listEnemies(encounter.id).filter((entry) => entry.status === "alive");
  const enemyIds = new Set(listEnemies(encounter.id).map((entry) => entry.id));
  const onTarget = (id: string) => Object.entries(pairs).filter(([attacker, targets]) => enemyIds.has(attacker) && targets.includes(id)).length;
  const limit = focusLimit(alive.length, others.length + 1);
  if (onTarget(target.id) < limit) {
    return null;
  }
  const free = inView.filter((sheet) => onTarget(sheet.id) < limit && couldStrike(encounter.id, enemy, sheet));
  return free.length
    ? `${onTarget(target.id)} enemies have already gone for ${target.name} this round, and ${enemy.displayName} can reach someone else: ${joined(free)}. Pick one of them. Nothing was spent.`
    : null;
}
