// A weapon that strikes from where it floats (Spiritual Weapon, build 46).
//
// SRD 5.1: it appears within 60 feet of the caster; as a bonus action on their
// turn they move it up to 20 feet and it strikes a creature within 5 feet of
// it. The attack used to be measured from the caster like a sword in the hand,
// so a cleric standing safely at the back could never use it.
//
// The square it hangs over is kept with the condition that is the spell, so it
// goes when the spell goes. It is no creature: it blocks nobody, and it may
// share a square. With no battle map there is nothing to measure.

import { getBattleMapForEncounter, getTokenByRef, listTokens } from "@/lib/db/battle-maps";
import { getSheetById, patchSheet } from "@/lib/db/sheets";
import { footprintDistance, footprintTiles } from "@/lib/battlemap/footprint";
import { hasLineOfSight } from "@/lib/battlemap/los";
import { blocksMove, inBounds, tileAt } from "@/lib/battlemap/types";
import { tokenFootprint } from "@/lib/dm/board-reach";
import type { ConditionMetaMap } from "@/lib/dm/condition-logic";
import type { GrantedAttack } from "@/lib/srd/condition-effect-types";
import type { CharacterSheet } from "@/lib/schemas/sheet";

const FEET_PER_TILE = 5;
type Square = { x: number; y: number };
export type FloatingStrike = { condition: string; at: Square | null; note: string };

// The square the weapon strikes `enemyId` from, or why it cannot get there.
export function planFloatingStrike(
  encounterId: string,
  sheet: CharacterSheet,
  enemyId: string,
  granted: { attack: GrantedAttack; condition: string },
): FloatingStrike | { refused: string } {
  const floats = granted.attack.floats;
  const map = getBattleMapForEncounter(encounterId);
  const target = map ? getTokenByRef(map.id, enemyId) : null;
  const holder = map ? getTokenByRef(map.id, sheet.id) : null;
  if (!floats || !map || !target || !holder) {
    return { condition: granted.condition, at: null, note: "" };
  }
  const name = granted.attack.name;
  const kept = (sheet.conditionMeta as ConditionMetaMap)[granted.condition]?.floatsAt;
  // A weapon carried over from another fight's map starts from its caster.
  const from: Square | null = kept && kept.encounterId === encounterId ? { x: kept.x, y: kept.y } : null;
  const origin = from ?? { x: holder.x, y: holder.y };
  const range = Math.floor((from ? floats.moveFeet : floats.appearFeet) / FEET_PER_TILE);
  const size = tokenFootprint(target);
  const body = footprintTiles(target, size);
  const taken = new Set(listTokens(map.id).flatMap((token) => footprintTiles(token, tokenFootprint(token)).map((tile) => `${tile.x},${tile.y}`)));

  const squares: Array<Square & { apart: number; shared: boolean }> = [];
  for (let y = target.y - 1; y <= target.y + size; y += 1) {
    for (let x = target.x - 1; x <= target.x + size; x += 1) {
      if (!inBounds(map.width, map.height, x, y) || body.some((tile) => tile.x === x && tile.y === y) || blocksMove(tileAt(map.terrain, map.width, x, y))) {
        continue;
      }
      squares.push({ x, y, apart: footprintDistance(origin, 1, { x, y }, 1), shared: taken.has(`${x},${y}`) });
    }
  }
  const inRange = squares.filter((square) => square.apart <= range);
  const open = inRange.filter((square) => hasLineOfSight(map.terrain, map.width, map.height, origin.x, origin.y, square.x, square.y));
  const stand = open.sort((a, b) => Number(a.shared) - Number(b.shared) || a.apart - b.apart)[0];
  if (stand) {
    return {
      condition: granted.condition,
      at: { x: stand.x, y: stand.y },
      note: from
        ? stand.apart > 0
          ? `${name} flies ${stand.apart * FEET_PER_TILE} ft to ${target.name}'s side and strikes from there`
          : `${name} strikes from where it hangs beside ${target.name}`
        : `${name} appears beside ${target.name}, ${stand.apart * FEET_PER_TILE} ft from ${sheet.name}, and strikes from there`,
    };
  }
  if (inRange.length) {
    return { refused: `A wall stands between ${from ? `the ${name}` : sheet.name} and ${target.name}. Pick another target for it. Nothing was spent.` };
  }
  const nearest = Math.min(...squares.map((square) => square.apart), footprintDistance(origin, 1, target, size)) * FEET_PER_TILE;
  return {
    refused: from
      ? `The ${name} hangs at (${origin.x},${origin.y}) and moves ${floats.moveFeet} ft a turn; ${target.name} is ${nearest} ft from it. Pick an enemy nearer the weapon. ${sheet.name}'s own position does not matter. Nothing was spent.`
      : `The ${name} appears within ${floats.appearFeet} ft of ${sheet.name}, and ${target.name} is ${nearest} ft away. Nothing was spent.`,
  };
}

// The weapon stays where it struck from, hit or miss.
export function settleFloatingWeapon(encounterId: string, sheetId: string, strike: FloatingStrike): void {
  const sheet = getSheetById(sheetId);
  if (!strike.at || !sheet || !sheet.conditions.includes(strike.condition)) {
    return;
  }
  const meta = sheet.conditionMeta as ConditionMetaMap;
  patchSheet(sheetId, {
    conditionMeta: { ...meta, [strike.condition]: { ...(meta[strike.condition] ?? {}), floatsAt: { ...strike.at, encounterId } } },
  });
}
