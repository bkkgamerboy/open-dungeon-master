// One attack order, every attack (build 45). The model called pc_attack once
// for "Bruce attacks the golem" and ended the turn with two swings unmade, and
// the player had to ask for them each time. The rest of the Attack action is
// now rolled in the same call: at the same target while it stands, then at
// the nearest enemy the same weapon can reach.
//
// Only a plain weapon attack is repeated. What the player spent on the first
// swing (a smite, a maneuver, inspiration, luck) is that swing's alone, and a
// player who asks for a single attack gets one (onlyOne).

import { getBattleMapForEncounter, getTokenByRef } from "@/lib/db/battle-maps";
import { getActiveEncounter, listEnemies } from "@/lib/db/encounters";
import { tilesApart } from "@/lib/dm/board-reach";
import { strictBooleanArgs } from "@/lib/dm/arg-coerce";

type Result = Record<string, unknown>;

// Arguments that say how the weapon is used, and so go on every swing.
const KEPT = ["characterId", "targetEnemyId", "weapon", "twoHanded", "powerAttack", "nonlethal", "advantage", "advantageReason"];
// Arguments that make the call something other than the Attack action's
// plain swing.
const ONE_OFF = ["spell", "bonusAttack", "offHand", "hordeBreaker", "whirlwind", "volley", "rapidStrike"];
const MOST = 8;

function parsed(rawArguments: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(strictBooleanArgs(rawArguments || "{}"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    // The handler has already refused malformed arguments.
    return null;
  }
}

const left = (result: Result) => (typeof result.attacksRemaining === "number" ? result.attacksRemaining : 0);

// The enemies still up, nearest to the attacker first.
function nearest(campaignId: string, characterId: string): string[] {
  const encounter = getActiveEncounter(campaignId);
  if (!encounter) {
    return [];
  }
  const map = getBattleMapForEncounter(encounter.id);
  const from = map ? getTokenByRef(map.id, characterId) : null;
  return listEnemies(encounter.id)
    .filter((enemy) => enemy.status === "alive")
    .map((enemy) => {
      const token = map ? getTokenByRef(map.id, enemy.id) : null;
      return { id: enemy.id, hidden: token?.hidden === true, apart: from && token ? tilesApart(from, token) : 0 };
    })
    .filter((entry) => !entry.hidden)
    .sort((a, b) => a.apart - b.apart)
    .map((entry) => entry.id);
}

// The first swing's result with the rest of the action's swings after it.
// `swing` is one more pc_attack, exactly as the model would have called it.
export function finishAttackAction(
  campaignId: string,
  rawArguments: string,
  first: Result,
  swing: (rawArguments: string) => Result,
): Result {
  const args = parsed(rawArguments);
  if ("error" in first || !args || args.onlyOne === true || left(first) < 1 || ONE_OFF.some((key) => args[key] !== undefined && args[key] !== false)) {
    return first;
  }
  const kept = Object.fromEntries(KEPT.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));
  const further: Result[] = [];
  let last = first;
  let target = String(args.targetEnemyId ?? "");
  while (left(last) > 0 && further.length < MOST) {
    const standing = nearest(campaignId, String(args.characterId ?? ""));
    // The one they chose while it stands, whatever is nearer.
    const wanted = standing.includes(target) || !last.dead ? [target] : standing;
    let next: Result | null = null;
    for (const id of wanted) {
      const result = swing(JSON.stringify({ ...kept, targetEnemyId: id }));
      if (!("error" in result)) {
        next = result;
        target = id;
        break;
      }
    }
    if (!next) {
      break;
    }
    further.push(next);
    last = next;
  }
  if (!further.length) {
    return first;
  }
  const { attacksRemaining: _left, extraAttack: _again, ...opening } = first;
  void _left;
  void _again;
  return {
    ...opening,
    furtherAttacks: further.map(({ attacksRemaining: _more, extraAttack: _hint, ...rest }) => {
      void _more;
      void _hint;
      return rest;
    }),
    allAttacks: `${1 + further.length} attacks of the Attack action were made in this one call; narrate every one of them. ${
      left(last) > 0 ? `${left(last)} more could reach nobody.` : "None are left this turn."
    }`,
  };
}
