// Whether one area holds every creature an area spell or ability names
// (docs/dnd-rules-audit-2026-10-09-extent.md, F13). A sphere, cube, cone,
// line or cylinder is laid once: from its point of origin (a point within
// range, or the caster for a Self spell) and, for a cone, a line or a cube,
// a direction. Every creature named must have a square inside that one
// shape. Reach from the caster alone let Burning Hands catch creatures on
// both sides of its caster and Fireball creatures 100 feet apart.
//
// On the battle map only: a fight with no board is theatre of the mind, and
// the DM's word places the area there.

import { SRD_AREAS, areaShapeFromText, type AreaShape } from "@/lib/battlemap/area-shape";
import { getEnemy } from "@/lib/db/encounters";
import { getBattleMapForEncounter, listTokens } from "@/lib/db/battle-maps";
import { findSpellByName } from "@/lib/content";
import { authoredSpellRow } from "@/lib/srd/spell-mechanics";
import { templateTiles, type TemplateShape } from "@/lib/battlemap/template";
import { footprintForSize, footprintTiles } from "@/lib/battlemap/footprint";
import { chebyshev, tileIndex, type XY } from "@/lib/battlemap/types";

const FEET_PER_TILE = 5;

export function spellAreaShape(spell: string, authors?: string | string[]): AreaShape | null {
  const entry = findSpellByName(spell, authors);
  if (entry) {
    const found = areaShapeFromText(String(entry.data.desc ?? ""), String(entry.data.range ?? ""));
    if (found) {
      return found;
    }
  }
  const authored = authoredSpellRow(spell);
  return (authored ? areaShapeFromText(authored.desc) : null) ?? SRD_AREAS[spell.trim().toLowerCase()] ?? null;
}

// A monster's area ability, read from the line its block prints.
export function abilityAreaShape(stats: { traits?: string[] }, ability: string): AreaShape | null {
  const key = ability.trim().toLowerCase();
  const line = (stats.traits ?? []).find((entry) => entry.toLowerCase().replace(/^[a-z ]+:\s*/, "").startsWith(key));
  return line ? areaShapeFromText(line) : null;
}

export { areaShapeFromText, type AreaShape };

type Creature = { id: string; name: string };

// Null when one placement of the area holds everyone named (or there is no
// board to judge on); the refusal otherwise.
export function areaProblem(input: {
  encounterId: string;
  casterId: string;
  casterName: string;
  label: string;
  area: AreaShape;
  // The spell's range in feet, for where a point of origin may sit.
  rangeFeet: number | null;
  creatures: Creature[];
  at?: XY;
  toward?: XY;
}): string | null {
  const map = getBattleMapForEncounter(input.encounterId);
  if (!map || !input.creatures.length) {
    return null;
  }
  const tokens = listTokens(map.id);
  const caster = tokens.find((token) => token.refId === input.casterId);
  const placed = input.creatures
    .map((creature) => {
      const token = tokens.find((entry) => entry.refId === creature.id);
      if (!token) return null;
      const size = token.kind === "enemy" ? getEnemy(token.refId)?.stats.size : undefined;
      const cells = footprintTiles({ x: token.x, y: token.y }, footprintForSize(size)).map((cell) => tileIndex(map.width, cell.x, cell.y));
      return { ...creature, at: { x: token.x, y: token.y }, cells };
    })
    .filter((entry): entry is Creature & { at: XY; cells: number[] } => Boolean(entry));
  if (!placed.length || (input.area.self && !caster)) {
    return null;
  }
  const shape: TemplateShape = input.area.shape === "cylinder" ? "sphere" : input.area.shape;
  const holds = (origin: XY, target: XY) => {
    const cells = new Set(templateTiles(map, { shape, origin, target, sizeFeet: input.area.feet }));
    return placed.every((creature) => creature.cells.some((cell) => cells.has(cell)));
  };
  const reach = Math.max(1, Math.round(input.area.feet / FEET_PER_TILE));
  const directions = (origin: XY): XY[] => {
    if (input.toward) return [input.toward];
    const aims = placed.map((creature) => creature.at);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx || dy) aims.push({ x: origin.x + dx * reach, y: origin.y + dy * reach });
      }
    }
    return aims;
  };
  // A Self area starts at the caster; any other at a point within range.
  let origins: XY[];
  if (input.area.self && caster) {
    origins = [{ x: caster.x, y: caster.y }];
  } else if (input.at) {
    if (caster && input.rangeFeet !== null && chebyshev(caster.x, caster.y, input.at.x, input.at.y) * FEET_PER_TILE > input.rangeFeet) {
      return `${input.label}'s point of origin (${input.at.x}, ${input.at.y}) is beyond its ${input.rangeFeet}-foot range from ${input.casterName}. Nothing was spent.`;
    }
    origins = [input.at];
  } else {
    // Any square that could be the centre: near every creature named, and
    // within range of the caster.
    const xs = placed.map((creature) => creature.at.x);
    const ys = placed.map((creature) => creature.at.y);
    origins = [];
    for (let y = Math.max(0, Math.max(...ys) - reach - 1); y <= Math.min(map.height - 1, Math.min(...ys) + reach + 1); y += 1) {
      for (let x = Math.max(0, Math.max(...xs) - reach - 1); x <= Math.min(map.width - 1, Math.min(...xs) + reach + 1); x += 1) {
        if (!caster || input.rangeFeet === null || chebyshev(caster.x, caster.y, x, y) * FEET_PER_TILE <= input.rangeFeet) {
          origins.push({ x, y });
        }
      }
    }
  }
  for (const origin of origins) {
    const aims = shape === "sphere" ? [origin] : directions(origin);
    if (aims.some((target) => holds(origin, target))) {
      return null;
    }
  }
  const names = placed.map((creature) => creature.name).join(", ");
  const where = input.area.self ? `from ${input.casterName}` : input.at ? `at (${input.at.x}, ${input.at.y})` : "anywhere in its range";
  return `${input.label}'s ${input.area.feet}-foot ${input.area.shape} cannot hold ${names} in one placement ${where}: an area catches only the creatures inside it. Name the creatures one ${input.area.shape} reaches${input.area.self ? " (towardX/towardY aims it)" : " (atX/atY places it)"}. Nothing was spent.`;
}

// Who stands in an instant area on the board: everyone, friend or foe, that
// the squares cover. The area is laid where the caster put it; with no square
// named, it is laid where it holds everyone named, as many enemies more as it
// can, and no ally who was not named. Null when there is no board, or the
// placement cannot be worked out (the caller's list then stands).
export function caughtInArea(input: {
  encounterId: string;
  casterId: string;
  area: AreaShape;
  rangeFeet: number | null;
  named: string[];
  at?: XY;
  toward?: XY;
}): { enemyIds: string[]; characterIds: string[]; at: XY } | null {
  const map = getBattleMapForEncounter(input.encounterId);
  if (!map) {
    return null;
  }
  const tokens = listTokens(map.id).filter((token) => token.kind === "pc" || (token.kind === "enemy" && getEnemy(token.refId)?.status === "alive"));
  const caster = tokens.find((token) => token.refId === input.casterId);
  const placed = tokens.map((token) => ({
    id: token.refId,
    enemy: token.kind === "enemy",
    at: { x: token.x, y: token.y },
    cells: footprintTiles(token, footprintForSize(token.kind === "enemy" ? getEnemy(token.refId)?.stats.size : undefined)).map((cell) => tileIndex(map.width, cell.x, cell.y)),
  }));
  const shape: TemplateShape = input.area.shape === "cylinder" ? "sphere" : input.area.shape;
  const selfArea = input.area.self;
  if (selfArea && !caster) {
    return null;
  }
  const inside = (origin: XY, target: XY) => {
    const cells = new Set(templateTiles(map, { shape, origin, target, sizeFeet: input.area.feet }));
    return placed.filter((entry) => entry.cells.some((cell) => cells.has(cell)) && !(selfArea && entry.id === input.casterId));
  };
  const answer = (caught: typeof placed, at: XY) => ({
    enemyIds: caught.filter((entry) => entry.enemy).map((entry) => entry.id),
    characterIds: caught.filter((entry) => !entry.enemy).map((entry) => entry.id),
    at,
  });
  const named = placed.filter((entry) => input.named.includes(entry.id));
  // Laid by the caster: whoever is there is caught.
  if (selfArea && caster && (shape === "sphere" || input.toward)) {
    const origin = { x: caster.x, y: caster.y };
    return answer(inside(origin, input.toward ?? origin), origin);
  }
  if (!selfArea && input.at) {
    if (caster && input.rangeFeet !== null && chebyshev(caster.x, caster.y, input.at.x, input.at.y) * FEET_PER_TILE > input.rangeFeet) {
      return null;
    }
    return answer(inside(input.at, input.toward ?? input.at), input.at);
  }
  if (!named.length) {
    return null;
  }
  // Only named: the best placement that holds them all.
  const reach = Math.max(1, Math.round(input.area.feet / FEET_PER_TILE));
  const spots: Array<{ origin: XY; target: XY }> = [];
  if (selfArea && caster) {
    const origin = { x: caster.x, y: caster.y };
    for (const entry of placed) {
      if (entry.enemy) spots.push({ origin, target: entry.at });
    }
  } else {
    const centre = named[0].at;
    for (let y = Math.max(0, centre.y - reach); y <= Math.min(map.height - 1, centre.y + reach); y += 1) {
      for (let x = Math.max(0, centre.x - reach); x <= Math.min(map.width - 1, centre.x + reach); x += 1) {
        if (!caster || input.rangeFeet === null || chebyshev(caster.x, caster.y, x, y) * FEET_PER_TILE <= input.rangeFeet) {
          spots.push({ origin: { x, y }, target: { x, y } });
        }
      }
    }
  }
  let best: { caught: typeof placed; at: XY; score: number } | null = null;
  for (const { origin, target } of spots) {
    const caught = inside(origin, target);
    if (!named.every((entry) => caught.includes(entry))) {
      continue;
    }
    const strays = caught.filter((entry) => !entry.enemy && !named.includes(entry)).length;
    const score = caught.filter((entry) => entry.enemy).length - strays * 100 - chebyshev(origin.x, origin.y, named[0].at.x, named[0].at.y) / 1000;
    if (!best || score > best.score) {
      best = { caught, at: origin, score };
    }
  }
  if (!best) {
    return null;
  }
  // Every placement would catch a friend nobody named: the list as sent.
  return best.score < -50 ? null : answer(best.caught, best.at);
}
