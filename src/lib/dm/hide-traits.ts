// Racial traits that let a character hide where others cannot, read by the
// Hide action (src/lib/dm/action-tools.ts) before it refuses someone a
// watcher sees clearly.
//
// SRD 5.1:
//   - Naturally Stealthy (lightfoot halfling): can attempt to hide even when
//     obscured only by a creature at least one size larger.
//   - Mask of the Wild (wood elf): can attempt to hide even when only lightly
//     obscured by foliage, heavy rain, falling snow, mist and other natural
//     phenomena.
// A trait answers only for the watchers it covers; any other clear view
// still stops the hide.
import { hasSkulker } from "@/lib/srd/feat-combat";
import { withZoneSteps, zoneHidesFrom } from "@/lib/dm/zone-rules";
import { enemySenses } from "@/lib/dm/attack-light";
import type { Campaign } from "@/lib/db/campaigns";
import { getBattleMapForEncounter, getTokenByRef, listTokens } from "@/lib/db/battle-maps";
import { getActiveEncounter, listEnemies } from "@/lib/db/encounters";
import { getSheetById } from "@/lib/db/sheets";
import { coverBetween, hasLineOfSight } from "@/lib/battlemap/los";
import { reachableTiles } from "@/lib/battlemap/movement";
import { pcMoveTraits } from "@/lib/battlemap/passage";
import { enemiesOnMapOf, footprintLookup, occupiedTiles, pcMoveBudget } from "@/lib/battlemap/view";
import { tilesApart } from "@/lib/dm/board-reach";
import { normalizeClock } from "@/lib/dm/calendar";
import { sizeForRace } from "@/lib/srd";
import { holdsFeature } from "@/lib/srd/trait-rules";
import { weatherPerceptionRider } from "@/lib/srd/weather";
import type { CharacterSheet } from "@/lib/schemas/sheet";

const SIZES = ["tiny", "small", "medium", "large", "huge", "gargantuan"];
const rank = (size: string | undefined) => {
  const at = SIZES.indexOf((size ?? "medium").toLowerCase());
  return at < 0 ? 2 : at;
};

// The squares a straight sight line crosses between two points, ends
// excluded, stepped the way the board's line of sight steps.
function squaresBetween(ax: number, ay: number, bx: number, by: number): Array<[number, number]> {
  const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
  const out: Array<[number, number]> = [];
  for (let step = 1; step < steps; step += 1) {
    out.push([Math.round(ax + ((bx - ax) * step) / steps), Math.round(ay + ((by - ay) * step) / steps)]);
  }
  return out;
}

// Mask of the Wild's cover: the sky's weather that lightly obscures (fog,
// heavy rain, driving snow), or dim light on an outdoor board.
function lightlyObscuredByNature(campaign: Campaign, map: { outdoors?: boolean; ambient?: string }): boolean {
  if (map.outdoors === false) {
    return false;
  }
  if (map.ambient === "dim") {
    return true;
  }
  return weatherPerceptionRider(normalizeClock(campaign.clock).weather).disadvantage;
}

export type Watcher = {
  name: string;
  feet: number;
  // The cheapest square the hider can still walk to this turn from which
  // none of the enemies on the board sees them clearly, or null.
  hideAt: { x: number; y: number; feet: number } | null;
};

// The nearest watcher who sees this character clearly and whom no trait of
// theirs answers, or null when nobody does. Same reading of the board as
// seenClearlyBy (attack-spatial.ts), watcher by watcher.
//
// Only an enemy on the hider's own map can refuse them. One the player is
// not shown (an ambusher still hidden, a shape past the dim light) used to
// refuse the hide by name, and the player could do nothing about it. Its
// passive Perception still counts against the Stealth roll (combat-actions.ts).
export function seenClearlyDespiteTraits(
  campaign: Campaign,
  encounterId: string,
  sheet: CharacterSheet,
): Watcher | null {
  const map = getBattleMapForEncounter(encounterId);
  const hider = map ? getTokenByRef(map.id, sheet.id) : null;
  if (!map || !hider) {
    return null;
  }
  const masked = holdsFeature(sheet, "mask of the wild") && lightlyObscuredByNature(campaign, map);
  if (masked) {
    return null;
  }
  // Skulker: lightly obscured is enough to hide, indoors or out (feat-combat.ts).
  if (hasSkulker(sheet) && (map.ambient === "dim" || lightlyObscuredByNature(campaign, map))) {
    return null;
  }
  const stealthy = holdsFeature(sheet, "naturally stealthy");
  const mySize = rank(sizeForRace(sheet.race));
  const tokens = listTokens(map.id);
  const enemies = listEnemies(encounterId);
  const enemiesById = new Map(enemies.map((enemy) => [enemy.id, enemy]));
  type Spot = { x: number; y: number };
  // A creature one size larger than the hider standing in a square the sight
  // line crosses.
  const screened = (from: Spot, at: Spot) =>
    squaresBetween(from.x, from.y, at.x, at.y).some(([x, y]) =>
      tokens.some((token) => {
        if (token.x !== x || token.y !== y || token.refId === sheet.id) {
          return false;
        }
        const other = getSheetById(token.refId);
        const size = other ? sizeForRace(other.race) : (enemiesById.get(token.refId)?.stats.size as string | undefined);
        return rank(size) > mySize;
      }),
    );
  const watchers = enemies.flatMap((enemy) => {
    const token = tokens.find((entry) => entry.refId === enemy.id);
    return enemy.status === "alive" && token && !token.hidden && !enemy.conditions.some((name) => name.toLowerCase() === "blinded")
      ? [{ enemy, token }]
      : [];
  });
  const seesAt = ({ enemy, token }: (typeof watchers)[number], at: Spot): boolean => {
    const dark = map.ambient === "dark" && hider.lightRadius <= 0;
    return (
      !dark &&
      hasLineOfSight(map.terrain, map.width, map.height, token.x, token.y, at.x, at.y) &&
      coverBetween(map.terrain, map.width, map.height, token.x, token.y, at.x, at.y) === 0 &&
      // A fog cloud or magical darkness between them hides as darkness does (zone-rules.ts).
      !zoneHidesFrom(map, token, { ...hider, x: at.x, y: at.y }, enemySenses(enemy)) &&
      !(stealthy && screened(token, at))
    );
  };
  const shown = enemiesOnMapOf(campaign.id, map, sheet);
  const seers = watchers
    .filter((watcher) => shown.has(watcher.enemy.id) && seesAt(watcher, hider))
    .map((watcher) => ({ name: watcher.enemy.displayName, feet: tilesApart(watcher.token, hider) * 5 }))
    .sort((a, b) => a.feet - b.feet);
  if (!seers.length) {
    return null;
  }

  // Where they could walk and hide. Judged against every enemy on the board
  // the DM has not hidden, so the square still works once they stand in it;
  // a hidden one is left out, or the advice would give it away.
  const encounter = getActiveEncounter(campaign.id);
  let hideAt: Watcher["hideAt"] = null;
  if (encounter?.id === encounterId) {
    const footprintOf = footprintLookup(enemiesById);
    const reach = reachableTiles(
      map.terrain,
      map.width,
      map.height,
      occupiedTiles(map, tokens, hider, footprintOf),
      hider,
      pcMoveBudget(campaign.id, encounter, map, sheet, hider).tiles,
      1,
      hider.movement === "fly",
      withZoneSteps(
        pcMoveTraits({ width: map.width, tokens, mover: hider, sheet, footprintOf, enemySize: (refId) => enemiesById.get(refId)?.stats.size }),
        map,
        "pc",
      ),
    );
    for (const [index, cost] of reach) {
      const at = { x: index % map.width, y: Math.floor(index / map.width) };
      if ((!hideAt || cost * 5 < hideAt.feet) && !watchers.some((watcher) => seesAt(watcher, at))) {
        hideAt = { ...at, feet: cost * 5 };
      }
    }
  }
  return { ...seers[0], hideAt };
}
