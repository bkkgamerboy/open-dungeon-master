import { emptyTurnLine, type EmptyTurnPlayer } from "@/lib/dm/empty-turn";
import { publishTitleCard } from "@/lib/dm/scene-state";
import { manualTraits } from "@/lib/dm/monster-traits";
import { coordinationForPrompt } from "@/lib/dm/coordination";
import { clipKeepingEnds } from "@/lib/dm/ask-logic";
import { findSpellByName } from "@/lib/content";
import { allSpellNames, spellLevelOf } from "@/lib/srd/spell-lists";
import { notReadyReason } from "@/lib/srd/spell-prep";
import {
  allocateSeq,
  getCampaignById,
  getCampaignSummaryState,
  getFloor,
  listMembers,
  setCampaignScene,
  setFloor,
  type Campaign,
} from "@/lib/db/campaigns";
import {
  createDmTurn,
  failStaleRunningTurns,
  getDmTurn,
  listPendingForTurn,
  saveDmTurn,
  type DmTurn,
} from "@/lib/db/dm-turns";
import { DM_HALTED_PREFIX } from "@/lib/campaign-types";
import { finishAttackAction } from "@/lib/dm/full-attack";
import { handlePcAttack, PC_ATTACK_PARKED } from "@/lib/dm/pc-attack";
import { normalizeEventKind, strictBooleanArgs } from "@/lib/dm/arg-coerce";
import { insertCampaignMessage, listMessagesPage, listRecentMessages } from "@/lib/db/messages";
import { narrationShown, takeNarrationSeq } from "@/lib/dm/narration-slot";
import { getRoll, listRecentRolls } from "@/lib/db/rolls";
import { listSheets } from "@/lib/db/sheets";
import { describeConditionDuration } from "@/lib/dm/condition-logic";
import { heldRollUserIds } from "@/lib/dice/held-rolls";
import { publishEphemeral, publishPersisted, publishWithSeq } from "@/lib/events";
import { generateImageTool, parseGenerateImageToolCall } from "@/lib/image-tool";
import { createStreamingArtifactFilter, extractReplyText, extractStoryText } from "@/lib/story-prompt";
import { salvageHeaderToolCalls, salvageJsonToolCalls } from "@/lib/dm/json-salvage";
import type { CharacterSheet } from "@/lib/schemas/sheet";
import { fulfillAutoImage } from "@/lib/dm/images";
import { imagesAvailable } from "@/lib/capabilities";
import { imageProducerReady } from "@/lib/image-generate";
import { enqueueNarrationAudio } from "@/lib/tts";
import { requestDmMessage } from "@/lib/dm/model";
import { releaseHarnessConversation } from "@/lib/harness/bridge";
import { toMcpTools } from "@/lib/harness/render";
import { setDmStatus } from "@/lib/dm/status";
import {
  extractToolCalls,
  resolveSheetRef,
  rollAsksFromClaims,
  salvageTextualToolCalls,
  salvageXmlToolCalls,
} from "@/lib/dm/rolls";
import { fakeRollMarkerRegex, stripToolText } from "@/lib/dm/tool-text";
import {
  collectExchanges,
  FAKE_ENCOUNTER_PROMPT,
  fightAnnounced,
  unrolledFigure,
  unrolledDamagePrompt,
} from "@/lib/dm/engine-boundary";
import { withoutAsides, type PartRead } from "@/lib/dm/claims-logic";
import { readAsides, readReply, registeringNames } from "@/lib/dm/claims";
import { modelTextLines } from "@/lib/dm/speech-lines";
import type { SpokenLine } from "@/lib/dm/speech";
import { markToolError } from "@/lib/dm/tool-errors";
import { dispatchAdjudication } from "@/lib/dm/invoke-dispatch";
import { gateAiCall } from "@/lib/dm/ai-gate";
import { characterAwaitingPlayer } from "@/lib/dm/player-word";
import { enemiesOwedTurn, personRunsTable } from "@/lib/dm/enemies-due";
import { intentAnswered, intentCorrection, intentNeedsTool, type MessageIntent } from "@/lib/dm/intent-logic";
import { itemToolCalled, lossToolCalled, ungrantedFinds, ungrantedPrompt, unrecordedLosses, unrecordedPrompt, unresolvedAttempts, unresolvedPrompt } from "@/lib/dm/follow-through";
import { handleCompleteBeat } from "@/lib/dm/arc";
import { tickWaypointsFromCalls } from "@/lib/dm/waypoint-tick";
import { revealTold } from "@/lib/dm/reveal";
import { enforceEngineBoundary } from "@/lib/dm/narration-guard";
import { announceAdventureOver, missingChoices } from "@/lib/dm/next-steps";
import {
  buildDmMessages,
  type DmGameState,
  completeBeatTool,
  movePartyTool,
  recallStoryTool,
  recordEventTool,
  requestPlayerInputTool,
  requestRollTool,
  sendWhisperTool,
  updateLocationTool,
} from "@/lib/dm/prompt";
import {
  deliverWhisper,
  FALLBACK_WHISPER_MESSAGE,
  handleSendWhisper,
  WHISPER_CAP_PER_TURN,
} from "@/lib/dm/whispers";
import {
  listPendingPlayerWhispers,
  listRecentWhispersForPrompt,
  markPlayerWhispersAnswered,
} from "@/lib/db/dm-whispers";
import { listChapters } from "@/lib/db/chapters";
import { listDmPrepNotes, listPublicCampaignNotes } from "@/lib/db/notes";
import { listActiveFacts } from "@/lib/db/facts";
import { consumePendingSparks, tickWorldState } from "@/lib/dm/world-tick";
import { buildDirectorBlock } from "@/lib/dm/director-logic";
import { takeDirectorArm } from "@/lib/db/director-arms";
import { listPins } from "@/lib/db/pins";
import { isStageEnabled } from "@/lib/dm/stages";
import { renderVariantRules } from "@/lib/dm/rules-logic";
import { customBackendIsPaid, storyContextTokens } from "@/lib/model-client";
import { endpointKind } from "@/lib/dm/sampling-logic";
import { sendsStableTools, uniqueTools } from "@/lib/stable-tools";
import { pickMomentPlacement } from "@/lib/dm/moment-placement";
import { restoreMentionedNpcs } from "@/lib/dm/npc-archive";
import { handleRecallStory } from "@/lib/dm/recall";
import { handleSearchLore, searchLoreTool } from "@/lib/dm/lore-search";
import { handleReadCard, readCardTool } from "@/lib/dm/prep-card-tool";
import { countPrepCards } from "@/lib/db/prep-cards";
import { handleWriteCampaignNote, writeCampaignNoteTool } from "@/lib/dm/note-tools";
import { buildTurnRetrieval } from "@/lib/dm/context-retrieval";
import { estimateTokens, promptWindowTokens } from "@/lib/dm/context-budget";
import { maybeProposeItemChange, offerLinesForPrompt } from "@/lib/dm/proposal-intercept";
import { maybeCloseChapter } from "@/lib/dm/chapter-close";
import {
  hasRecentIdenticalEvent,
  insertCharacterEvent,
  listRecentEventsForCampaign,
  CHARACTER_EVENT_KINDS,
  type CharacterEventKind,
} from "@/lib/db/character-events";
import { enqueueLocationMap } from "@/lib/dm/maps";
import {
  getCurrentLocation,
  getLocationByName,
  listLocations,
  routesOf,
  setLocationLinks,
  updateCurrentLocationDetails,
  upsertCurrentLocation,
  withNewNames,
} from "@/lib/db/locations";
import { followsWritten } from "@/lib/db/written-layout";
import { fightPlace, moveTarget, placeTold, readMoveConsent } from "@/lib/dm/move-consent";
import { ELSEWHERE_TOOLS, heldCallText, heldFightText, heldMoveText, movesAllowed, toldMovePrompt, type MoveVerdict } from "@/lib/dm/move-consent-logic";
import { narrationTellsWritten, placesShown, roomsAhead, WRITTEN_ARRIVAL_CUE, writtenArrivalPrompt } from "@/lib/dm/written-places";
import { foldName } from "@/lib/language/text-logic";
import { sceneIds } from "@/lib/ambience/catalog";
import { compactHistoryInBackground } from "@/lib/dm/compaction";
import { createDeltaBatcher } from "@/lib/dm/delta-buffer";
import {
  applyDmMutation,
  MUTATION_CAP_PER_TURN,
  MUTATION_TOOL_NAMES,
  mutationTools,
} from "@/lib/dm/mutations";
import { describeBudget } from "@/lib/dm/action-budget";
import { castBuffTool } from "@/lib/dm/cast-tools";
import {
  advanceAfterTurn,
  fightOwnsFloor,
  settleTurn,
  turnHolder,
  applyEncounterCall,
  ENCOUNTER_CAP_PER_TURN,
  ENCOUNTER_TOOL_NAMES,
  encounterTools,
  ensureInitiativeProgress,
} from "@/lib/dm/encounter-tools";
import { handleRequestRoll } from "@/lib/dm/invoke-roll";
import { restTools } from "@/lib/dm/rest-tools";
import { checkTools, CHECK_TOOL_NAMES } from "@/lib/dm/check-tools";
import { hazardTools, HAZARD_TOOL_NAMES } from "@/lib/dm/hazard-tools";
import { splitDamageTool, SPLIT_DAMAGE_TOOL_NAMES } from "@/lib/dm/split-damage";
import { petTools, PET_TOOL_NAMES } from "@/lib/dm/pet-tools";
import { socialTools, SOCIAL_TOOL_NAMES, handleSetNpc, npcRosterForPrompt } from "@/lib/dm/social-tools";
import { conversationPartners, latestExchange, orderRoster } from "@/lib/dm/conversation-logic";
import { worldForPrompt } from "@/lib/dm/world-prompt";
import { spellAuthorsFor } from "@/lib/dm/spell-authors";
import {
  relationshipTools,
  RELATIONSHIP_TOOL_NAMES,
  relationshipRosterForPrompt,
} from "@/lib/dm/relationship-tools";
import { PARTY_TOOL_NAMES, packAnimalTools, partyTools } from "@/lib/dm/party-tools";
import { SCENE_TOOL_NAMES, sceneTools } from "@/lib/dm/scene-tools";
import { AMBIENCE_TOOL_NAMES, ambienceTools, followSceneAmbience } from "@/lib/dm/ambience-tools";
import { MOUNT_TOOL_NAMES, mountTools } from "@/lib/dm/mount-tools";
import { effectTools, EFFECT_TOOL_NAMES } from "@/lib/dm/effect-tools";
import { worldTools, WORLD_TOOL_NAMES } from "@/lib/dm/world-tools";
import { exploreTools, EXPLORE_TOOL_NAMES } from "@/lib/dm/explore-tools";
import { betweenLinesBySheet } from "@/lib/dm/between-lines";
import { BINDER_TOOL_NAMES, binderTools } from "@/lib/dm/binder-tools";
import { FACTION_TOOL_NAMES, factionTools } from "@/lib/dm/faction-tools";
import { SHOP_TOOL_NAMES, shopTools, shopsBlock } from "@/lib/dm/shop-tools";
import { preparedEncounterTools, preparedFightsBlock } from "@/lib/dm/prepared-encounter-tool";
import { SETTLEMENT_TOOL_NAMES, settlementTools } from "@/lib/dm/settlement-tools";
import { placeIsWritten, populateSettlement } from "@/lib/dm/settlement";
import { listFactions } from "@/lib/db/factions";
import { getParty } from "@/lib/db/party";
import { renderFactionsForPrompt } from "@/lib/dm/faction-logic";
import {
  applyCompanionCall,
  COMPANION_TOOL_NAMES,
  companionTools,
} from "@/lib/dm/companion-tools";
import { campaignHasFought, getActiveEncounter, listEnemies, type Encounter } from "@/lib/db/encounters";
import { getBattleMapForEncounter, getTokenByRef, listTokens } from "@/lib/db/battle-maps";
import { pcMoveBudget } from "@/lib/battlemap/view";
import { serializeMapForPrompt } from "@/lib/battlemap/serialize";
import { suggestEnemies } from "@/lib/bestiary";
import { extraBlockLines } from "@/lib/bestiary/block-sections";

const MUTATION_NAMES = new Set<string>(MUTATION_TOOL_NAMES);
const ENCOUNTER_NAMES = new Set<string>(ENCOUNTER_TOOL_NAMES);

// One DM turn is a bounded tool loop: narrate -> maybe request rolls ->
// server rolls -> model interprets -> ... -> final narration. The model
// never invents dice results; every number comes from src/lib/dice.
//
// The turn is a PERSISTED state machine (dm_turns): when a roll belongs to
// a player using physical dice, the turn saves its conversation, parks as
// awaiting_rolls, and the queue job ends. Submitting the roll enqueues
// resumeDmTurn, which appends the results and continues. Parked turns
// survive restarts.
// Exported for the retry path (src/lib/dm/retry-turn.ts), which has to know
// where a resumed turn may re-enter the loop.
// Six since build 40 (was four): a search that rolls, rolls treasure, hands
// the finds over and then narrates needs four calls before any correction or
// a move_party beside it, and on the last call the tools are closed, so a
// fifth step left the finds told but never given, or the roll never made.
// Calls past what a turn needs are never made: the loop ends as soon as a
// reply needs no follow-up.
export const MAX_MODEL_CALLS = 6;

// Tools whose results decide an outcome the model cannot know yet (a hit, a
// save, a contest, damage or healing rolled): narration written in the same
// model call is a premature guess and is withheld from players. A plain
// request_roll is not here, because the prose beside it is the set-up (and,
// for a player on physical dice, the ask to roll); its damage kind is.
const OUTCOME_TOOLS = new Set([
  "pc_attack",
  "cast_at_enemy",
  "enemy_attack",
  "damage_enemy",
  "aoe_damage",
  "take_action",
  "cast_at_player",
  "legendary_action",
  "legendary_resist",
  "lair_action",
  "pet_attack",
  "apply_hazard",
  "use_reaction",
  "split_damage",
  "cast_buff",
  "heal",
  "apply_damage",
  "use_item",
  "use_resource",
  "stabilize",
]);

function resolvesOutcome(toolCall: { name: string; rawArguments: string }): boolean {
  if (toolCall.name === "request_roll") {
    try {
      return (JSON.parse(toolCall.rawArguments || "{}") as { kind?: unknown }).kind === "damage";
    } catch {
      return false;
    }
  }
  return OUTCOME_TOOLS.has(toolCall.name);
}

type TurnContext = {
  campaign: Campaign;
  sheets: CharacterSheet[];
  sheetsById: Map<string, CharacterSheet>;
  realDiceUserIds: Set<string>;
};

// Compact snapshot of the active encounter for the GAME STATE block. Exact
// HP is model-facing only; clients get vague health states elsewhere.
function buildEncounterState(campaignId: string, sheets: CharacterSheet[]) {
  const encounter = getActiveEncounter(campaignId);
  if (!encounter) {
    return null;
  }
  const enemies = listEnemies(encounter.id);
  const due = enemiesOwedTurn(encounter);
  const staged = new Set(
    encounter.order
      .filter((entry) => entry.kind === "pc")
      .map((entry) => (entry.kind === "pc" ? entry.characterId : "")),
  );
  return {
    round: encounter.round,
    orderReady: encounter.orderReady,
    order: encounter.orderReady
      ? encounter.order.map((entry, index) => ({
          name: entry.name,
          current: index === encounter.turnIndex,
        }))
      : [],
    awaitingInitiative: encounter.orderReady
      ? []
      : sheets.filter((sheet) => !staged.has(sheet.id)).map((sheet) => sheet.name),
    turnBudget: encounter.turnBudget ? describeBudget(encounter.turnBudget) : null,
    movementLeft: encounter.orderReady ? movementLeft(campaignId, encounter, sheets) : null,
    awaitingPlayer: characterAwaitingPlayer(campaignId)?.name ?? null,
    ...(due.length
      ? {
          enemiesDue: {
            before: encounter.order[encounter.turnIndex].name,
            enemies: due.map((enemy) => ({ enemyId: enemy.id, name: enemy.displayName })),
          },
        }
      : {}),
    enemies: enemies.map((enemy) => ({
      enemyId: enemy.id,
      name: enemy.displayName,
      hp: `${enemy.currentHp}/${enemy.maxHp}`,
      ac: enemy.ac,
      status: enemy.status,
      // Durations render inline so the model sees "stunned (2 more rounds)".
      conditions: enemy.conditions.map((condition) => {
        const meta = enemy.conditionMeta[condition];
        if (meta?.rounds) {
          return `${condition} (${describeConditionDuration(meta.rounds)} left)`;
        }
        if (meta?.saveEnds) {
          return `${condition} (save ends: ${meta.saveEnds.ability.toUpperCase()} DC ${meta.saveEnds.dc})`;
        }
        return condition;
      }),
      attacks: enemy.stats.attacks,
      // The trait lines, then the printed half of the block (scores,
      // skills, senses, languages, spells) for blocks that carry one.
      traits: [...enemy.stats.traits, ...extraBlockLines(enemy.stats)],
      // What the engine does not resolve on this block: the DM's to apply
      // (src/lib/dm/monster-traits.ts).
      ...(manualTraits(enemy.stats).length ? { byHand: manualTraits(enemy.stats) } : {}),
      resist: enemy.stats.resist,
      immune: enemy.stats.immune,
      vulnerable: enemy.stats.vulnerable,
      concentration: enemy.concentration,
    })),
    map: buildMapText(encounter.id, sheets),
  };
}

// The acting character's movement left this turn, from the budget the
// board lights and the move route enforces, so a typed move is answered
// with the board's number rather than a guess.
function movementLeft(campaignId: string, encounter: Encounter, sheets: CharacterSheet[]): string | null {
  const entry = encounter.order[encounter.turnIndex];
  const sheet = entry.kind === "pc" ? sheets.find((candidate) => candidate.id === entry.characterId) : undefined;
  const map = sheet ? getBattleMapForEncounter(encounter.id) : null;
  const token = sheet && map ? getTokenByRef(map.id, sheet.id) : null;
  if (!sheet || !map || !token) {
    return null;
  }
  const { speed, tiles } = pcMoveBudget(campaignId, encounter, map, sheet, token);
  return `${sheet.name} ${tiles * 5} ft (speed ${speed} ft)`;
}

// The DM is omniscient on the battle map: full grid, all positions, plus
// per-combatant status notes (downed PCs, enemy conditions).
function buildMapText(encounterId: string, sheets: CharacterSheet[]): string | null {
  const map = getBattleMapForEncounter(encounterId);
  if (!map) {
    return null;
  }
  const statuses = new Map<string, string>();
  for (const sheet of sheets) {
    if (sheet.deathSaves?.dead) {
      statuses.set(sheet.id, "DEAD");
    } else if (sheet.deathSaves?.stable) {
      statuses.set(sheet.id, "STABLE at 0 HP");
    } else if (sheet.currentHp <= 0) {
      statuses.set(sheet.id, "DYING at 0 HP");
    }
  }
  for (const enemy of listEnemies(encounterId)) {
    if (enemy.status === "alive" && enemy.conditions.length) {
      statuses.set(enemy.id, enemy.conditions.join(", "));
    }
  }
  // The drawn board, so the model sees the doors, with the shut ones named.
  return serializeMapForPrompt({ ...map, terrain: map.drawnTerrain }, listTokens(map.id), statuses);
}

function loadContext(campaign: Campaign): TurnContext {
  const sheets = listSheets(campaign.id);
  const members = listMembers(campaign.id);
  const realDiceUserIds = heldRollUserIds(campaign.gameSettings.dicePolicy, members);
  return {
    campaign,
    sheets,
    sheetsById: new Map(sheets.map((sheet) => [sheet.id, sheet])),
    realDiceUserIds,
  };
}

export async function startDmTurn(campaignId: string) {
  const campaign = getCampaignById(campaignId);
  if (!campaign || campaign.status !== "active") {
    return;
  }
  failStaleRunningTurns(campaignId);

  // 400 recent messages always over-covers the prompt builder's 100k-char
  // budget; the full transcript stays in the DB for compaction and chapters.
  const history = listRecentMessages(campaignId, 400);
  // Coalesced follow-up turn with nothing new to answer (the previous turn
  // already covered every message): skip instead of narrating into silence.
  // Pending player whispers count as new input: they never appear in the
  // message history, so without this check a whisper-triggered turn would
  // wrongly skip itself.
  const pendingWhispers = listPendingPlayerWhispers(campaignId);
  if (
    history.length &&
    history[history.length - 1].authorType === "dm" &&
    !pendingWhispers.length
  ) {
    setDmStatus(campaignId, "idle");
    return;
  }

  setDmStatus(campaignId, "thinking");

  const context = loadContext(campaign);
  // Combat can never wedge on missing initiative: when nothing is pending,
  // stragglers are auto-rolled before the prompt is built.
  ensureInitiativeProgress(campaign);
  const { summary, coveredCount } = getCampaignSummaryState(campaignId);
  const currentLocation = getCurrentLocation(campaignId);
  // Variant rules always ride; house rules and world lore are retrieved
  // against the current moment (one local embed, keyword fallback).
  // Naming an archived NPC brings them back before the prompt is built, so
  // the DM sees them on the very turn the party asks after them rather than
  // one turn late.
  restoreMentionedNpcs(campaignId, history.slice(-4).map((entry) => entry.content).join("\n"));

  // Optional stages (src/lib/dm/stages.ts): all default on, so this changes
  // nothing until an operator opts out.
  const stages = campaign.gameSettings.stages;
  // The tool definitions ride on every call of this turn and were never
  // budgeted (issue #120), so they come off the window before any block is
  // packed, here and in the retrieval budget.
  const toolTokens = dmTurnToolTokens(campaign);
  const retrieval = isStageEnabled(stages, "retrieval")
    ? await buildTurnRetrieval(campaign, history, toolTokens)
    : { variantRulesBlock: renderVariantRules(campaign.gameSettings.variantRules), houseRulesBlock: "", loreBlock: "" };
  // Taken (read and deleted in one statement) rather than read-then-clear, so
  // two turns racing cannot both fire the same directive. It is consumed here,
  // before the conversation is persisted below, which is what makes a retry
  // correct: retry-turn.ts replays that stored conversation, so the directive
  // is still in the prompt it re-runs, neither lost nor applied twice.
  const directorArm = takeDirectorArm(campaignId);
  const directorBlock = buildDirectorBlock(directorArm);
  if (directorArm) {
    // Clear the armed badge for every client now that the steer is spent.
    publishPersisted(campaignId, "director_armed", {
      armed: false,
      oneShot: null,
      absoluteCommand: "",
    });
  }
  // The table's WorldForge: what it says of who and what the newest messages
  // and the scene put in play, then hidden truths, ties and secrets.
  const world = worldForPrompt(campaignId, {
    // The newest message whole (to a bound) and the end of each older one:
    // what a passage ends on is what is in play now, and the first 600
    // characters of each left out a figure the narration introduced last
    // (the same cut issue 250 found in Ask).
    text: [
      campaign.scene,
      ...history.slice(-6).map((entry, index, recent) =>
        clipKeepingEnds(entry.content, index === recent.length - 1 ? 2_400 : 600, 150, () => "..."),
      ),
    ]
      .filter(Boolean)
      .join("\n"),
  });
  const promptState: DmGameState = {
      campaign,
      // The window the prompt is actually being built against; without this
      // every budget silently fell back to the default rather than the
      // campaign's configured model. Less the tool definitions and the reply
      // reserve (promptWindowTokens), which the packer cannot see.
      contextLimitTokens: promptWindowTokens(storyContextTokens(campaign.settings), toolTokens),
      toolTokens,
      variantRulesBlock: retrieval.variantRulesBlock,
      houseRulesBlock: retrieval.houseRulesBlock,
      loreBlock: retrieval.loreBlock,
      loreTrace: retrieval.loreTrace,
      factionsBlock: renderFactionsForPrompt(listFactions(campaign.id), getParty(campaign.id).reputation, true),
      worldBlock: world.block,
      shopsBlock: shopsBlock(campaign),
      preparedFightsBlock: preparedFightsBlock(campaign),
      members: listMembers(campaignId),
      sheets: context.sheets,
      encounter: buildEncounterState(campaignId, context.sheets),
      enemySuggestions: suggestEnemies(
        campaign.gameSettings,
        context.sheets.map((sheet) => sheet.level),
        10,
      ),
      recentRolls: listRecentRolls(campaignId, 5),
      storySummary: summary,
      // The newest message the summaries cover, by the compaction watermark's
      // own offset semantics. A watermark past the transcript (a hand-edited
      // or imported database) covers everything there is, and a turn is
      // never lost to it.
      summaryCoveredSeq: coveredCount
        ? (listMessagesPage(campaignId, coveredCount - 1, 1)[0]?.seq ?? history.at(-1)?.seq ?? null)
        : null,
      // Off unless asked: with the turn-to-turn state after the history, the
      // default local model (Qwen3.6-35B, llama-server) skipped the roll on an
      // explicit search in five of six scripted runs, narrating what was found
      // with no dice; with the state in the system message it rolled in three
      // of three, and on main in three of four. DM_MOMENT_AFTER_HISTORY=1
      // sends it after the history, so a server that caches the prompt's
      // start reuses the whole history from one turn to the next; an agent
      // program moves it itself (src/lib/harness/render.ts).
      momentAfterHistory: campaign.settings.textProvider !== "harness" && process.env.DM_MOMENT_AFTER_HISTORY === "1",
      // A paid public API re-reads the whole transcript at full price, and on
      // OpenAI's newer models writes it to the cache at 1.25x, every turn the
      // state above it changes: there the whole game state goes after the
      // transcript up to the last narration and before the players' newest
      // lines, so the history is reused and the newest line is still read
      // last (src/lib/dm/moment-placement.ts). Local models keep the order
      // above.
      momentPlacement: pickMomentPlacement({
        provider: campaign.settings.textProvider,
        paid:
          campaign.settings.textProvider === "custom" &&
          customBackendIsPaid(campaign.settings.customBaseUrl, campaign.settings.customApiKey),
        env: {
          DM_MOMENT_PLACEMENT: process.env.DM_MOMENT_PLACEMENT,
          DM_MOMENT_AFTER_HISTORY: process.env.DM_MOMENT_AFTER_HISTORY,
        },
      }),
      currentLocation: currentLocation
        ? {
            name: currentLocation.name,
            layoutDescription: currentLocation.layoutDescription,
            // A written place's own exits, not every place the party came
            // from or the DM named (routesOf).
            connections: routesOf(currentLocation),
            written: currentLocation.writtenLayout.trim() !== "",
          }
        : null,
      // The written rooms one step on, so the model moves the party into the
      // room the adventure wrote instead of one it guesses at.
      roomsAhead: roomsAhead(campaignId, currentLocation),
      recentPlayerLine: [...history].reverse().find((message) => message.authorType === "player")?.content.slice(0, 400) ?? "",
      visitedLocationNames: listLocations(campaignId)
        .filter((location) => location.visited)
        .map((location) => location.name)
        .slice(0, 15),
      recentEventsByCharacter: new Map(
        [...listRecentEventsForCampaign(campaignId, 3)].map(([characterId, events]) => [
          characterId,
          events.map((event) => event.summary),
        ]),
      ),
      // Afflictions, lifestyle and downtime (src/lib/dm/between-lines.ts).
      betweenBySheet: betweenLinesBySheet(campaignId, context.sheets),
      pins: listPins(campaignId).map((pin) => ({ text: pin.text })),
      chapters: listChapters(campaignId)
        .filter((chapter) => chapter.status === "closed")
        .map((chapter) => ({
          id: chapter.id,
          index: chapter.index,
          title: chapter.title,
          oneLiner: chapter.highlights[0] ?? "",
          // The full sealed summary; the LOD renderer decides per chapter
          // whether the prompt gets all of it or just its first sentence.
          summary: chapter.summary || chapter.highlights[0] || "",
        })),
      publicNotes: listPublicCampaignNotes(campaignId, 10).map((note) => ({
        pinned: note.pinned,
        title: note.title,
        body: note.body,
      })),
      dmPrepNotes: listDmPrepNotes(campaignId, 8).map((note) => ({ title: note.title, body: note.body })),
      facts: listActiveFacts(campaignId).map((fact) => ({
        category: fact.category,
        subject: fact.subject,
        fact: fact.fact,
        pinned: fact.pinned,
        knownBy: fact.knownBy,
      })),
      directorNotes: consumePendingSparks(campaignId).map((spark) => spark.text),
      directorBlock,
      // Whoever the party is talking to or about leads the roster with their
      // whole line (build 44, src/lib/dm/conversation-logic.ts); the prompt
      // keeps the first twenty, which used to be the first twenty by name.
      npcs: (() => {
        const roster = npcRosterForPrompt(campaignId);
        const partners = conversationPartners(roster, latestExchange(history), campaign.gameSettings.tableLanguage);
        return orderRoster(roster, partners, currentLocation?.name ?? "").map((npc) => ({
          ...npc,
          world: world.npcNotes.get(npc.name),
        }));
      })(),
      relationships:
        campaign.gameSettings.relationships === "off"
          ? []
          : relationshipRosterForPrompt(campaignId),
      recentWhispers: listRecentWhispersForPrompt(campaignId, 10),
      pendingPlayerWhispers: pendingWhispers.map((whisper) => ({
        from: whisper.characterName,
        content: whisper.content,
      })),
      // What waits on a player's answer and what was settled lately
      // (issue 239), so an accepted offer is never asked about again.
      offers: offerLinesForPrompt(campaignId, context.sheetsById),
      coordinationBlock: coordinationForPrompt(campaignId),
  };
  const conversation = buildDmMessages(promptState, history);

  const turn = createDmTurn(campaignId, conversation);
  // The narration holds its place from the start, not only once words are on
  // screen: a move posted while the model is still thinking was not in this
  // prompt, so it belongs after this turn's narration, and it is still the
  // last message when the coalesced follow-up turn looks for something to
  // answer (src/lib/dm/narration-slot.ts).
  narrationShown(campaignId, turn.id);
  // buildDmMessages fills this in on the state object it was handed, so the
  // trace is carried onto the turn row rather than recomputed.
  turn.contextTrace = promptState.contextTrace ?? null;
  // Remember which player whispers this turn's prompt carries; finalize()
  // marks them answered only when the turn succeeds.
  turn.playerWhisperIds = pendingWhispers.map((whisper) => whisper.id);
  saveDmTurn(turn);
  await advance(context, turn);
}

export async function resumeDmTurn(campaignId: string, turnId: string) {
  const campaign = getCampaignById(campaignId);
  const turn = getDmTurn(turnId);
  if (!campaign || campaign.status !== "active" || !turn || turn.status !== "awaiting_rolls") {
    return;
  }
  const pendings = listPendingForTurn(turnId);
  if (pendings.some((pending) => pending.status === "pending")) {
    return;
  }
  // A person holds the seat now: the table switched from the AI while this
  // turn waited on a roll, or it was a pass delegated on the person's behalf.
  // The rolls already published and applied what they apply; there is no
  // model to hand them to, so the turn closes as a person's does rather than
  // narrating at a table the AI no longer runs.
  if (personRunsTable(campaign)) {
    if (takeNarrationSeq(campaignId, turn.id) !== null) {
      // A message posted while the turn waited reserved a place for its
      // narration, and nothing will fill it; the draft bubble lets it go.
      publishEphemeral(campaignId, "dm_draft_seq", { seq: null });
    }
    turn.status = "done";
    saveDmTurn(turn);
    setDmStatus(campaignId, "idle");
    return;
  }

  // Answer each parked tool call with the roll the player entered (or the
  // digital fallback), in creation order.
  for (const pending of pendings) {
    const roll = pending.rollId ? getRoll(pending.rollId) : null;
    if (!roll) {
      continue;
    }
    if (!turn.rollIds.includes(roll.id)) {
      turn.rollIds.push(roll.id);
    }
    turn.conversation.push({
      role: "tool",
      ...(pending.toolCallId ? { tool_call_id: pending.toolCallId } : {}),
      content: JSON.stringify({
        total: roll.total,
        dice: roll.breakdown.terms,
        ...(pending.dc !== null ? { dc: pending.dc, success: roll.total >= pending.dc } : {}),
        ...(roll.breakdown.crit ? { crit: roll.breakdown.crit } : {}),
        rolledBy: pending.status === "submitted" ? "the player, with physical dice" : "the server",
        note: "Narrate this real result. Do not roll again for the same action.",
        // What the server already did with this roll (initiative locked,
        // damage applied); the model must narrate from it, not repeat it.
        ...(pending.combatNote ? { combat: pending.combatNote } : {}),
      }),
    });
  }

  // Positions may have changed while the turn was parked (the mover's own
  // click-to-move never wakes the DM), so the map snapshot baked into the
  // turn's GAME STATE can be stale. Hand the model a fresh one.
  const context = loadContext(campaign);
  const encounter = getActiveEncounter(campaignId);
  if (encounter) {
    const mapText = buildMapText(encounter.id, context.sheets);
    if (mapText) {
      turn.conversation.push({
        role: "user",
        content: `[GAME STATE UPDATE] Combatants may have moved while you waited on rolls. Current battle map (authoritative, replaces the one above):\n${mapText}`,
      });
    }
  }

  turn.status = "running";
  saveDmTurn(turn);
  setDmStatus(campaignId, "narrating");
  // The place it held while parked, or a fresh one after a restart: a move
  // posted while the model reads the rolls sits after this narration.
  narrationShown(campaignId, turn.id);
  await advance(context, turn);
}

// Retry entry point (src/lib/dm/retry-turn.ts): re-enter a halted turn from
// its persisted conversation. Lives here because advance() and loadContext()
// are turn internals; the retry's own guards run before this is called.
export async function reenterDmTurn(campaign: Campaign, turn: DmTurn) {
  // A retried turn thinks again before it speaks; a move posted meanwhile
  // belongs after its narration, as on the turn's first run.
  narrationShown(campaign.id, turn.id);
  await advance(loadContext(campaign), turn);
}

// A throwing tool handler used to leave dm_turns stuck at 'running' until
// failStaleRunningTurns reaped it ten minutes later, with the table watching
// a DM that never speaks. Any unexpected throw now finalizes the turn at
// once. Parked turns return with status 'awaiting_rolls' and are left alone.
async function advance(context: TurnContext, turn: DmTurn) {
  try {
    await runAdvance(context, turn);
  } catch (error) {
    console.error("[dm-turn] advance failed", error);
    if (turn.status === "running") {
      finalize(context, turn, "The Dungeon Master hit an internal error and had to stop this turn.", []);
    } else {
      setDmStatus(context.campaign.id, "idle");
    }
  } finally {
    // An agent program narrating this turn is stopped the moment the turn
    // is done, parked for dice or failed. A no-op for every other provider.
    releaseHarnessConversation(turn.conversation);
  }
}

// The tools one DM model call is offered. Rebuilt on every call in the loop:
// the moment start_encounter succeeds mid-turn, the combat tools must appear
// on the very next call. Encounter tools ignore DM_LEAN_TOOLS; they are the
// point of combat. Rest tools only exist outside combat.
export function dmTurnTools(
  campaign: Campaign,
  inEncounter: boolean,
  imageEnabled: boolean,
  leanTools: boolean,
): unknown[] {
  return [
    requestRollTool,
    requestPlayerInputTool,
    movePartyTool,
    updateLocationTool,
    recordEventTool,
    ...(isStageEnabled(campaign.gameSettings.stages, "recall") ? [recallStoryTool] : []),
    searchLoreTool,
    // Only a campaign with prep cards can answer it (issue #301).
    ...(countPrepCards(campaign.id) ? [readCardTool] : []),
    writeCampaignNoteTool,
    sendWhisperTool,
    ...(campaign.storyArc ? [completeBeatTool] : []),
    ...checkTools,
    ...hazardTools,
    ...(inEncounter ? [splitDamageTool] : []),
    ...petTools,
    ...socialTools,
    ...(inEncounter ? [] : relationshipTools(campaign)),
    ...(inEncounter ? [] : worldTools),
    // Lifting a load, lifestyles, downtime, diseases, madness and poisons
    // (src/lib/dm/explore-tools.ts); downtime refuses itself in a fight.
    ...exploreTools,
    // Handouts and the quest log are read at the table's pace, not mid-round.
    ...(inEncounter ? [] : binderTools),
    ...(inEncounter ? [] : factionTools),
    ...(inEncounter ? [] : shopTools),
    ...(inEncounter || !campaign.gameSettings.worldSimulation ? [] : settlementTools),
    // The party's shared pack and common purse. Out of combat only, like
    // the rest of the world tools: nobody rummages in the group kit while
    // initiative is running.
    ...(inEncounter ? [] : partyTools),
    // The pack animals: out of a fight always (a farmer's thanks can be a
    // mule), and in one while there is an animal to strike.
    ...(!inEncounter || campaign.party?.packAnimals?.length ? packAnimalTools : []),
    // Effects are offered in and out of combat: a blessing lands mid-fight
    // as often as a curse lands in a throne room.
    ...effectTools,
    // Structured non-combat scenes and mounts are both out-of-combat
    // business: a chase clock and an initiative order are two answers to
    // the same question, and nobody saddles up mid-round.
    ...(inEncounter ? [] : sceneTools),
    // Sound is offered in and out of a fight: a sting lands mid-round as
    // often as a bed changes between them. Silent for a table that has
    // the library switched off, which is why it is gated here rather
    // than left to the handler to refuse.
    ...(campaign.gameSettings.ambienceEnabled ? ambienceTools : []),
    ...(inEncounter ? [] : mountTools),
    ...encounterTools(inEncounter),
    // The table's prepared fights, by name, when it has any (#154).
    ...(inEncounter ? [] : preparedEncounterTools(campaign)),
    castBuffTool,
    ...(inEncounter ? [] : restTools),
    ...companionTools(campaign),
    ...(leanTools ? [] : mutationTools),
    ...(imageEnabled ? [generateImageTool] : []),
    ];
}

// What the tool definitions cost on a call, by the same chars/4 proxy as
// every other block (the local tokenizer measures the JSON at ~4.3 chars a
// token, so the proxy errs slightly high). A fight can start mid-turn and
// swap the set offered, so the larger of the two sets is charged: the prompt
// is packed once, before the first call, and has to leave room for either.
// An agent program is handed the whole catalogue once, in and out of a fight
// alike (dmTurnToolCatalogue), so that is what it is charged.
export function dmTurnToolTokens(campaign: Campaign): number {
  const imageEnabled = campaign.settings.imageGenerationEnabled && campaign.settings.autoImages;
  const leanTools = process.env.DM_LEAN_TOOLS === "1";
  if (campaign.settings.textProvider === "harness") {
    return estimateTokens(JSON.stringify(toMcpTools(dmTurnToolCatalogue(campaign, imageEnabled, leanTools))));
  }
  // OpenAI's own API is sent one list on every call (dmStableTools): for a
  // table that has fought, every tool. The turn a table's first fight opens
  // in is packed for the larger set and sent every tool from that fight's
  // start, a few thousand tokens over, which OpenAI's window has room for.
  if (
    campaign.settings.textProvider === "custom" &&
    sendsStableTools(endpointKind(campaign.settings.customBaseUrl), { DM_STABLE_TOOLS: process.env.DM_STABLE_TOOLS }) &&
    campaignHasFought(campaign.id)
  ) {
    return estimateTokens(JSON.stringify(dmTurnToolUnion(campaign, imageEnabled, leanTools)));
  }
  return Math.max(
    estimateTokens(JSON.stringify(dmTurnTools(campaign, false, imageEnabled, leanTools))),
    estimateTokens(JSON.stringify(dmTurnTools(campaign, true, imageEnabled, leanTools))),
  );
}

// Every tool a turn could offer at any point, in or out of a fight. An agent
// program reads its tool list once, when it starts (src/lib/harness/bridge.ts),
// so a turn that starts a fight must already have the combat tools on it; the
// bridge refuses any call the loop is not offering at that moment.
export function dmTurnToolCatalogue(campaign: Campaign, imageEnabled: boolean, leanTools: boolean): unknown[] {
  return [
    ...dmTurnTools(campaign, false, imageEnabled, leanTools),
    ...dmTurnTools(campaign, true, imageEnabled, leanTools),
  ];
}

// Every tool the table could be offered, in a fight or out of one, each
// once and always in this order.
export function dmTurnToolUnion(campaign: Campaign, imageEnabled: boolean, leanTools: boolean): unknown[] {
  return uniqueTools(dmTurnToolCatalogue(campaign, imageEnabled, leanTools));
}

// The one tool list a table's DM calls send to OpenAI's own API, with each
// call's offer as the subset the model may call (ChatRequestOptions
// .stableTools, src/lib/stable-tools.ts). The list is the start of the
// prompt OpenAI caches, and the set offered changes when a fight begins or
// ends and is empty on a call with its tools closed; each of those calls
// wrote the rules and the whole transcript to the cache again at 1.25x.
// Every tool, for a table that has fought: a fight then opens and closes
// with the cache intact, for the price of reading the other set's
// definitions from it on every call. A table that never has, a game of
// talk and travel, pays nothing for tools it would not use: its list is
// the set offered between fights, and only a call with its tools closed
// changes, to none of them callable. Measured on a scripted evening of
// seven turns with one short fight (scripts/measure-prompt-cache.mjs
// MEASURE_FIGHT=1): 42% less spent on the prompt; with no fight, every
// tool would have cost 20% more.
export function dmStableTools(campaign: Campaign, imageEnabled: boolean, leanTools: boolean): unknown[] {
  return campaignHasFought(campaign.id)
    ? dmTurnToolUnion(campaign, imageEnabled, leanTools)
    : dmTurnTools(campaign, false, imageEnabled, leanTools);
}

// The same list for the calls that replay a turn's conversation outside its
// loop (the tools-closed rescue, the owed whisper replies, the narration
// rewrite, a reroll, a continue), from the same settings the loop reads.
export function turnStableTools(campaign: Campaign): unknown[] {
  return dmStableTools(
    campaign,
    Boolean(campaign.settings.imageGenerationEnabled && campaign.settings.autoImages),
    process.env.DM_LEAN_TOOLS === "1",
  );
}

function offersTool(tools: unknown[], name: string): boolean {
  return tools.some((tool) => (tool as { function?: { name?: string } })?.function?.name === name);
}

const squashed = (text: string) => text.replace(/\s+/g, " ").trim();

// Each call's text reaches the table's draft bubble as it streams
// (dm_delta), before the turn has read it. Some of it is then withheld from
// the narration: the narrator's asides or a reply that was only a plan,
// text beside an attack, a fight or a blow told in prose alone and sent
// back, a card the prose played without its tool, a loop cut to its first
// copy, a call that failed partway. The draft would show that text, run
// into the next call's, until the turn ended. So when what a call streamed
// is not what it left in the narration (the parts from keptFrom on), the
// table is sent the narration kept so far to show in its place, possibly
// nothing. A client that does not know the event ignores it.
function resetDraftIfWithheld(campaignId: string, turn: DmTurn, shown: string, keptFrom: number) {
  if (!shown.trim() || squashed(turn.narrationParts.slice(keptFrom).join(" ")) === squashed(shown)) {
    return;
  }
  publishEphemeral(campaignId, "dm_draft_reset", { text: turn.narrationParts.join("\n\n").trim() });
}

async function runAdvance(context: TurnContext, turn: DmTurn) {
  const { campaign, sheets, sheetsById } = context;
  const campaignId = campaign.id;
  let failed = "";
  let spotlightSet = false;

  const imageEnabled =
    campaign.settings.imageGenerationEnabled && campaign.settings.autoImages;
  // DM_LEAN_TOOLS=1 trims the mutation tools if the model's tool fidelity
  // suffers under the full set.
  const leanTools = process.env.DM_LEAN_TOOLS === "1";
  // Chapters close on story progress, not message volume: the DM reports a
  // finished beat with complete_beat and that ends the chapter. One per
  // advance() run, so a single reply can never burn several beats.
  let beatCompleted = false;
  // Whether the beat that completed carried waypoints (a whole chapter's
  // worth of story, chapter-close.ts weighs it so), and whether the DM
  // claimed a beat the checklist refused (chapter-close.ts checks the
  // checklist against play right away instead of on its cadence).
  let beatGated = false;
  let beatClaimed = false;
  // Whisper cap is per advance() run, not persisted: a resumed turn simply
  // gets a fresh allowance, which the bounded call loop keeps small.
  let whisperCount = 0;
  // One suggested note per advance() run keeps the DM from papering the
  // lead's approval queue in a single reply.
  let noteCount = 0;
  // One shot at fixing a fight announced in prose without start_encounter; a
  // model that ignores the correction keeps its text rather than looping.
  let encounterNudged = false;
  // The same single shot for an arrival somewhere the adventure writes that
  // the reply described as a different room (handleLocationCall).
  let writtenNudged = false;
  // The written places GAME STATE showed the model this turn (the turn's
  // prompt was built from the record as it stands now: a resumed turn's
  // moves so far each handed the model their text in their results).
  const shownPlaces = placesShown(campaignId, getCurrentLocation(campaignId));
  // The same single shot for a blow landed in prose alone: a damage figure
  // that no tool rolled this turn (unrolledFigure).
  let damageNudged = false;
  // What each kept reply was read for, by its persisted text, so the guard
  // at the end of the turn reads only what no read covered.
  const partReads = new Map<string, PartRead>();
  // Whether the last call, sent with toolChoice "none", came back with tool
  // calls anyway (see narrateAfterToolLeak).
  let finalCallLeaked = false;
  // The card the player played, when their action came from the Hand as an
  // attack or a cast, and whether the one corrective call for it was spent.
  const card = cardPlayed(context);
  let intentNudged = false;
  // Whether an empty reply was already asked again, and whether the call
  // that ended the loop came back empty (see narrateAfterToolLeak).
  let emptyRetried = false;
  let lastReplyEmpty = false;
  // One more try at a call the backend failed on its own side (a public
  // API's server error, a cut stream), outside the call budget. Nothing a
  // failed call asked for ran, so asking again repeats nothing.
  let failureRetried = false;
  // One shot at a reply that was only the model's plan, not narration (the
  // reader's aside claims: src/lib/dm/claims-logic.ts).
  let planNudged = false;
  // One shot each at a reply that leaves what a player declared half done
  // (build 40, src/lib/dm/follow-through.ts): an attempt begun with its
  // outcome left open, and finds the narration hands over that no tool gave.
  let unresolvedNudged = false;
  let gainNudged = false;
  // And one at a thing of theirs the narration takes away that no tool did.
  let lossNudged = false;
  // The party goes somewhere only when a player says so (build 49,
  // src/lib/dm/move-consent.ts). What the table said is read once; each
  // place is asked about once, and again only after new dice, which can
  // carry the party off (a fall, a failed save against a trap).
  const tableHistory = listRecentMessages(campaignId, 40);
  const consentRead = new Map<string, MoveVerdict[] | null>();
  const moveConsent = async (places: readonly string[], narration: string, called: boolean) => {
    const key = JSON.stringify([called, turn.rollIds.length, ...places.map(foldName)]);
    if (!consentRead.has(key)) {
      consentRead.set(
        key,
        await readMoveConsent(campaign, { label: `turn ${turn.id}`, places, history: tableHistory, sheets, narration, called }),
      );
    }
    return consentRead.get(key) ?? null;
  };
  // Whether a move nobody chose was held this turn: until it ends, no fight
  // starts, since it would be the one waiting at that place. And the single
  // shot at an arrival told with no move_party at all.
  let moveHeld = false;
  let toldMoveNudged = false;
  // What the current call streamed to the draft, and how many narration
  // parts the turn held before it. Settled once the call's text is kept or
  // withheld for good: before the next call (a correction sends the model
  // straight back), before its tools run, and when the loop ends.
  let shown = "";
  let shownFrom = turn.narrationParts.length;
  const settleDraft = () => {
    resetDraftIfWithheld(campaignId, turn, shown, shownFrom);
    shown = "";
    shownFrom = turn.narrationParts.length;
  };

  while (turn.callIndex < MAX_MODEL_CALLS) {
    settleDraft();
    const finalCall = turn.callIndex === MAX_MODEL_CALLS - 1;
    // Rebuilt each iteration (see dmTurnTools).
    const inEncounter = Boolean(getActiveEncounter(campaignId));
    const tools = dmTurnTools(campaign, inEncounter, imageEnabled, leanTools);
    // Fresh reasoning-artifact filter per model call; each call is its own
    // stream. Withheld trailing text is flushed after the call completes.
    const filter = createStreamingArtifactFilter();
    const batcher = createDeltaBatcher((text) => {
      shown += text;
      narrationShown(campaignId, turn.id);
      publishEphemeral(campaignId, "dm_delta", { text });
    });
    const { message, error, finishReason } = await requestDmMessage(campaign.settings, turn.conversation, {
      tools,
      stableTools: dmStableTools(campaign, imageEnabled, leanTools),
      harness: {
        campaignId,
        catalogue: dmTurnToolCatalogue(campaign, imageEnabled, leanTools),
        turn: true,
      },
      // Force pure narration on the last permitted call so a tool-happy
      // model cannot loop forever.
      toolChoice: finalCall ? "none" : "auto",
      // Thinking mode on tool-decision calls only: without it qwen3.6-35b
      // narrates right past its tools (0/11 tool calls in live combat);
      // with it, rolls and encounters fire reliably. The forced-narration
      // final call skips it to keep turns snappy. DM_THINKING=0 disables.
      thinking: !finalCall && process.env.DM_THINKING !== "0",
      onDelta: (text) => {
        const visible = filter.push(text);
        if (visible) {
          batcher.push(visible);
        }
      },
    });

    if (error) {
      batcher.flush();
      const payload = (await error.json().catch(() => null)) as
        | { error?: string; detail?: string; reason?: string; transient?: boolean }
        | null;
      const headline = payload?.error || "The Dungeon Master could not reach the model backend.";
      // The server log keeps the status and everything the backend said
      // (out of memory, a crash), so an operator can tell a blip from a
      // server that is down.
      console.error(
        `[dm-turn] call ${turn.callIndex}: the model call failed (${error.status}): ${headline}${payload?.detail ? ` The backend said: ${payload.detail}` : ""}`,
      );
      if (payload?.transient && !failureRetried) {
        // The streamed part of the failed call is withdrawn by the
        // settleDraft at the top of the loop.
        failureRetried = true;
        console.warn(`[dm-turn] call ${turn.callIndex}: asking the backend once more`);
        continue;
      }
      // The table reads one line, with the backend's own reason when it is
      // a public API's (model-client.ts tableReason): a server on the LAN
      // keeps its words in the log, where they can name internal hosts.
      failed = payload?.reason ? `${headline.replace(/\.$/, "")}: ${payload.reason}` : headline;
      break;
    }

    batcher.push(filter.flush());
    batcher.flush();
    if (process.env.DM_DEBUG) {
      console.log(
        `[dm-debug] call ${turn.callIndex}: content=${JSON.stringify(String(message?.content ?? "").slice(0, 300))} tool_calls=${JSON.stringify(message?.tool_calls ?? null).slice(0, 500)}`,
      );
    }
    // gpt-oss on vLLM sometimes ends a call on its reasoning alone: no text
    // and no tool call (PR #53). Nothing was said or done, so the same call
    // is simply asked again, once a turn and outside the call budget. An
    // empty last call is caught after the loop instead.
    lastReplyEmpty =
      !extractReplyText(message?.content).trim() && !extractToolCalls(message?.tool_calls).length;
    // An empty reply that stopped at the output cap is the window running
    // out, not the model declining to speak (issue #120: the prompt filled
    // the window and a thinking model hit the cap mid-thought). Named in the
    // log so an operator finds it without recording the requests.
    if (lastReplyEmpty && finishReason === "length") {
      const trace = turn.contextTrace;
      console.warn(
        `[dm-turn] call ${turn.callIndex}: the model hit its output cap before any text or tool call (finish_reason=length)` +
          (trace ? `; the prompt was packed at ~${trace.promptTokens} of ${trace.limitTokens} tokens` : "") +
          ". The context window is likely too small for the prompt plus a reply: raise it (OPENAI_COMPAT_CONTEXT) or set DM_LEAN_TOOLS=1.",
      );
    }
    if (lastReplyEmpty && !finalCall && !emptyRetried) {
      emptyRetried = true;
      continue;
    }
    turn.callIndex += 1;

    // Salvage tool calls the model wrote as literal text so they still run
    // (and never reach players as raw text), then merge them with the
    // structured calls under synthetic ids for tool-result pairing. Five
    // nets, in order: a call's recipient header written as text (an
    // OpenAI-format model addressing the tool in its reply), the model's
    // native XML dialect (llama-server's
    // extraction intermittently misses it), bare JSON arguments (read before
    // extractStoryText, which takes a reply that is one JSON object for the
    // structured story format and would swallow it), bracket leaks, prose
    // roll-asks.
    const headerSalvage = salvageHeaderToolCalls(extractReplyText(message?.content), tools);
    const xmlSalvage = salvageXmlToolCalls(headerSalvage.text);
    const jsonSalvage = salvageJsonToolCalls(xmlSalvage.text, tools);
    const salvage = salvageTextualToolCalls(extractStoryText(jsonSalvage.text));
    // The reply's prose, read once by the claims reader (src/lib/dm/claims.ts)
    // for the rolls it asks in words, a fight it announces, a blow it lands,
    // who speaks its quoted lines, the narrator's asides to itself and, with
    // the guard on, what it claims. Not read on the forced final call, where
    // nothing found could run (only its asides are read, below); nor when
    // the reply already rolls (no double dice); nor beside an attack, whose
    // text is dropped below. Kept prose left unread is read by the guard at
    // the end of the turn. So an aside beside request_roll stays: that text
    // is the line setting up the roll, and reading it would cost a call on
    // every roll for a sentence the follow-up narrates past.
    const structuredCalls = [
      ...extractToolCalls(message?.tool_calls),
      ...headerSalvage.calls,
      ...xmlSalvage.calls,
      ...jsonSalvage.calls,
      ...salvage.calls,
    ];
    const replyRead =
      !finalCall &&
      Boolean(salvage.text.trim()) &&
      !structuredCalls.some((toolCall) => toolCall.name === "request_roll" || resolvesOutcome(toolCall));
    // A correction sends the model back for a call with tools, then the
    // narration after it: only while the next call is not the last.
    const followThroughRoom = turn.callIndex < MAX_MODEL_CALLS - 1;
    const read = replyRead
      ? await readReply(campaign, sheets, turn, salvage.text, {
          inEncounter,
          encounterNudged,
          damageNudged,
          registering: registeringNames(structuredCalls),
          // In a fight an attempt is the action tools' (take_action, the
          // Hand), and the intent correction covers a card left unresolved.
          unresolved: followThroughRoom && !unresolvedNudged && !inEncounter,
          gain:
            followThroughRoom &&
            !gainNudged &&
            !itemToolCalled([...calledToolNames(turn.conversation), ...structuredCalls.map((toolCall) => toolCall.name)]),
          loss:
            followThroughRoom &&
            !lossNudged &&
            !lossToolCalled([...calledToolNames(turn.conversation), ...structuredCalls.map((toolCall) => toolCall.name)]),
        })
      : null;
    const claims = read?.claims ?? [];
    const proseRolls = rollAsksFromClaims(salvage.text, claims, sheets);
    const salvagedCalls = [...headerSalvage.calls, ...xmlSalvage.calls, ...jsonSalvage.calls, ...salvage.calls, ...proseRolls.calls];
    const visibleText = proseRolls.text;
    const echoedToolCalls = salvagedCalls.length
      ? [
          ...(Array.isArray(message?.tool_calls) ? message.tool_calls : []),
          ...salvagedCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.rawArguments },
          })),
        ]
      : message?.tool_calls;
    const toolCalls = [...extractToolCalls(message?.tool_calls), ...salvagedCalls];
    // Only an action this table's turn can be offered is run. The lists
    // below sort calls by name alone, so without this a model could reach a
    // tool the table's settings had taken off its list (pictures switched
    // off, a stage disabled, the lean set) simply by naming it. A call from
    // the other side of a fight still runs, as it always has: the model
    // often starts a fight and swings in one reply, and each action checks
    // the state it needs. A refused call is answered with an error below.
    const catalogue = dmTurnToolCatalogue(campaign, imageEnabled, leanTools);
    const offered = toolCalls.filter((toolCall) => offersTool(catalogue, toolCall.name));
    // A move no player chose does not run, nor does what the reply does at
    // the place it never reached: every call after the move, and any fight
    // or journey in the reply. Each is answered with why, the prose is held
    // back, and the model tells the scene where the party really stands.
    const heldResults = new Map<(typeof toolCalls)[number], Record<string, unknown>>();
    {
      const standing = getCurrentLocation(campaignId);
      const moves = offered.flatMap((toolCall) => {
        const place = toolCall.name === "move_party" ? moveTarget(toolCall.rawArguments, standing) : null;
        return place ? [{ toolCall, place }] : [];
      });
      const spokenSoFar = [...turn.narrationParts, visibleText ?? ""].filter((part) => part.trim()).join("\n\n");
      if (standing && moves.length) {
        const verdicts = await moveConsent(moves.map((move) => move.place), spokenSoFar, true);
        const allowed = verdicts ? movesAllowed(verdicts) : moves.length;
        if (allowed < moves.length) {
          moveHeld = true;
          const here = allowed > 0 ? moves[allowed - 1].place : standing.name;
          const from = toolCalls.indexOf(moves[allowed].toolCall);
          toolCalls.forEach((toolCall, index) => {
            if (index === from) {
              heldResults.set(toolCall, { error: heldMoveText(here, moves[allowed].place) });
            } else if (index > from || ELSEWHERE_TOOLS.has(toolCall.name)) {
              heldResults.set(toolCall, { error: heldCallText(here) });
            }
          });
        } else {
          moveHeld = false;
        }
      }
      // A fight waiting somewhere else, started without the move.
      for (const toolCall of offered) {
        if (!standing || heldResults.has(toolCall) || moves.length) {
          continue;
        }
        if (moveHeld && ELSEWHERE_TOOLS.has(toolCall.name)) {
          heldResults.set(toolCall, { error: heldFightText(standing.name, "") });
        } else if (toolCall.name === "run_prepared_encounter") {
          const place = fightPlace(campaignId, toolCall.rawArguments);
          const verdicts = place ? await moveConsent([place], spokenSoFar, true) : null;
          if (place && verdicts && movesAllowed(verdicts) === 0) {
            moveHeld = true;
            heldResults.set(toolCall, { error: heldFightText(standing.name, place) });
          }
        }
      }
    }
    const runnable = offered.filter((toolCall) => !heldResults.has(toolCall));
    if (finalCall && toolCalls.length) {
      finalCallLeaked = true;
    }
    // The foes as they stand before the calls run: end_encounter names
    // none of its own, and a fight waypoint needs them (waypoint-tick.ts).
    const foesBefore = (() => {
      const standing = getActiveEncounter(campaignId);
      return standing ? listEnemies(standing.id).map((enemy) => enemy.displayName) : [];
    })();
    // Text streamed alongside an attack-resolving tool call is the model
    // guessing the outcome before the dice exist ("the blade bites deep" on
    // what turns out to be a miss). Drop it from the persisted narration;
    // the tool result comes back this same turn and the follow-up call
    // narrates from the real numbers. It stays in the echoed assistant
    // message, so the model keeps its own context.
    const calledAttackTool = toolCalls.some(resolvesOutcome);
    // Hand-written "[roll:...]" markers rolled nothing (real markers are
    // appended by finalize() from actual roll ids); drop them before the
    // text is persisted so players never see dead bookkeeping tokens.
    const prose = (visibleText ?? "").replace(fakeRollMarkerRegex(), "").trim();
    // The narrator's asides ("I'll check how the table records that before
    // she answers") are the model talking to itself, not the story: the
    // sentences the reader quoted as asides are cut from what the table
    // reads, and the echoed message keeps the reply whole for the model's
    // own context. The final call's prose was not read above, so its asides
    // are read on their own: it goes to the table as it is.
    const narration = withoutAsides(
      prose,
      read ? claims : finalCall && prose ? await readAsides(campaign, sheets, turn, prose) : [],
    );
    // Nothing of the story left: the reply was only the model's plan. Beside
    // tool calls nothing of it is kept, and the turn owes the narration of
    // what those calls did (needsFollowUp below); with none, it is sent back
    // once (planNudged). On the final call it is simply not kept.
    const planOnly = Boolean(prose) && !narration;
    const planBesideCalls = planOnly && toolCalls.length > 0 && !finalCall;
    // On the last call the tools never run (toolChoice "none"; a leaked call
    // is dropped), so its prose is the only narration there will be.
    if (narration && !heldResults.size && (!calledAttackTool || finalCall)) {
      turn.narrationParts.push(narration);
      if (read) {
        partReads.set(narration, read);
      }
    }
    const rollCalls = runnable.filter((toolCall) => toolCall.name === "request_roll");
    const inputCalls = runnable.filter(
      (toolCall) => toolCall.name === "request_player_input",
    );
    const mutationCalls = runnable.filter((toolCall) => MUTATION_NAMES.has(toolCall.name));
    const encounterCalls = runnable.filter((toolCall) => ENCOUNTER_NAMES.has(toolCall.name));
    const castBuffCalls = runnable.filter((toolCall) => toolCall.name === "cast_buff");
    const restCalls = runnable.filter((toolCall) => toolCall.name === "take_rest");
    const companionCalls = runnable.filter((toolCall) =>
      COMPANION_TOOL_NAMES.has(toolCall.name),
    );
    const locationCalls = runnable.filter(
      (toolCall) => toolCall.name === "move_party" || toolCall.name === "update_location",
    );
    const eventCalls = runnable.filter((toolCall) => toolCall.name === "record_event");
    const beatCalls = runnable.filter((toolCall) => toolCall.name === "complete_beat");
    const recallCalls = runnable.filter((toolCall) => toolCall.name === "recall_story");
    const searchLoreCalls = runnable.filter((toolCall) => toolCall.name === "search_lore");
    const readCardCalls = runnable.filter((toolCall) => toolCall.name === "read_card");
    const noteCalls = runnable.filter((toolCall) => toolCall.name === "write_campaign_note");
    const whisperCalls = runnable.filter((toolCall) => toolCall.name === "send_whisper");
    const checkCalls = runnable.filter((toolCall) =>
      (CHECK_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );
    const hazardCalls = runnable.filter((toolCall) =>
      (HAZARD_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );
    const splitCalls = runnable.filter((toolCall) =>
      (SPLIT_DAMAGE_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );
    const petCalls = runnable.filter((toolCall) =>
      (PET_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );
    const socialCalls = runnable.filter((toolCall) =>
      (SOCIAL_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );
    // A social_check or npc_reaction produces a roll the model must narrate
    // from; a lone set_npc is bookkeeping like record_event.
    const socialRollCalls = socialCalls.filter((toolCall) => toolCall.name !== "set_npc");
    const setNpcCalls = socialCalls.filter((toolCall) => toolCall.name === "set_npc");
    const relationshipCalls = runnable.filter((toolCall) =>
      (RELATIONSHIP_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );
    const worldCalls = runnable.filter(
      (toolCall) =>
        (WORLD_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (EXPLORE_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (PARTY_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (EFFECT_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (SCENE_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (MOUNT_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (AMBIENCE_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (BINDER_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (FACTION_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (SHOP_TOOL_NAMES as readonly string[]).includes(toolCall.name) ||
        (SETTLEMENT_TOOL_NAMES as readonly string[]).includes(toolCall.name),
    );

    const accepted = new Set<(typeof toolCalls)[number]>();
    // Location bookkeeping is synchronous and cheap; maps render async on
    // the media queue when vision allows.
    const locationResults = new Map<string, Record<string, unknown>>();
    // Asked only when a map could be drawn at all, so a table with maps off
    // or no image backend never waits on a probe.
    const picturesAvailable =
      locationCalls.length > 0 &&
      campaign.gameSettings.mapsEnabled &&
      imageProducerReady(campaign.settings) &&
      (await imagesAvailable(campaign.settings));
    // The moves into written places, weighed below once every call is in.
    const writtenMoves: WrittenMove[] = [];
    // A fight still open when the party walks on is a fight whose XP is
    // never paid: XP comes when the fight closes in the engine, and the
    // party lead's only way to close it was an abort. So the party does not
    // leave for somewhere else while one is open, unless this same reply
    // closes it (end_encounter, or enemy_flees for the ones that ran).
    const closesFight = runnable.some((call) => call.name === "end_encounter" || call.name === "enemy_flees");
    for (const locationCall of locationCalls) {
      const leaving =
        locationCall.name === "move_party" && !closesFight ? openFightRefusal(campaign.id, locationCall.rawArguments) : null;
      const result = leaving
        ? { error: leaving }
        : handleLocationCall(campaign, locationCall.name, locationCall.rawArguments, picturesAvailable);
      if (result._written) {
        writtenMoves.push(result._written as WrittenMove);
      }
      delete result._written;
      if (result.movedToNewLocation) {
        delete result.movedToNewLocation;
        // Link the narration message finalize() writes to the new area so
        // the chat can show its map inline; only when a map exists or one
        // was just enqueued, so the placeholder can never dangle forever.
        if (result._mapAvailable && typeof result._locationId === "string") {
          turn.locationId = result._locationId;
        }
      }
      delete result._locationId;
      delete result._mapAvailable;
      locationResults.set(locationCall.id ?? locationCall.name, result);
      if (!("error" in result)) {
        accepted.add(locationCall);
      }
    }
    // The written rooms this reply told without their text: a first arrival
    // somewhere GAME STATE never showed, or given a layout of a different
    // room, and, where the party stops, a return whose arrival the prose
    // tells as some other room (an old guess remembered from the story).
    // A room the reply only passes through on the way back is not told.
    const rewrittenPlaces: string[] = [];
    writtenMoves.forEach((move, index) => {
      const shown = shownPlaces.has(foldName(move.name));
      const stop = index === writtenMoves.length - 1 && getCurrentLocation(campaignId)?.name === move.name;
      const unread = !shown && (move.firstVisit || (stop && !narrationTellsWritten(narration, move.text)));
      if ((move.mismatch || unread) && !rewrittenPlaces.includes(move.name)) {
        rewrittenPlaces.push(move.name);
      }
    });
    for (const move of writtenMoves) {
      shownPlaces.add(foldName(move.name));
    }
    const recallResults = new Map<string, Record<string, unknown>>();
    for (const recallCall of recallCalls) {
      recallResults.set(
        recallCall.id ?? "recall_story",
        await handleRecallStory(campaign, recallCall.rawArguments),
      );
    }
    const searchLoreResults = new Map<string, Record<string, unknown>>();
    for (const searchLoreCall of searchLoreCalls) {
      searchLoreResults.set(
        searchLoreCall.id ?? "search_lore",
        await handleSearchLore(campaignId, searchLoreCall.rawArguments),
      );
    }
    const readCardResults = new Map<string, Record<string, unknown>>();
    for (const readCardCall of readCardCalls) {
      readCardResults.set(readCardCall.id ?? "read_card", handleReadCard(campaign, readCardCall.rawArguments));
    }
    // Notes deliver as pending suggestions immediately (like whispers); the
    // lead approves them in the notes panel.
    const noteResults = new Map<string, Record<string, unknown>>();
    for (const noteCall of noteCalls) {
      let result: Record<string, unknown>;
      if (noteCount >= 1) {
        result = { error: "Note limit reached for this turn." };
      } else {
        result = handleWriteCampaignNote(campaign, noteCall.rawArguments);
        if (!("error" in result)) {
          noteCount += 1;
        }
      }
      noteResults.set(noteCall.id ?? "write_campaign_note", result);
    }
    const eventResults = new Map<string, Record<string, unknown>>();
    for (const eventCall of eventCalls) {
      eventResults.set(
        eventCall.id ?? "record_event",
        handleRecordEvent(campaign, eventCall.rawArguments, sheets, sheetsById),
      );
    }
    // set_npc is bookkeeping like record_event: it runs here, before the
    // follow-up decision, so a roster entry sent beside narration is never
    // dropped for want of a follow-up call.
    const setNpcResults = new Map<string, Record<string, unknown>>();
    for (const npcCall of setNpcCalls) {
      const result = handleSetNpc(campaign, npcCall.rawArguments);
      setNpcResults.set(npcCall.id ?? "set_npc", result);
      if (!("error" in result)) {
        accepted.add(npcCall);
      }
    }
    // Waypoints tick before the beat is judged, so an arrival and the beat
    // it lands in the same reply resolve in order (issue #31). The location
    // calls above already ran; the rest of the tools tick again below.
    await tickWaypointsFromCalls(campaignId, toolCalls.filter((toolCall) => !heldResults.has(toolCall)), { enemyNames: foesBefore, accepted });
    const beatResults = new Map<string, Record<string, unknown>>();
    for (const beatCall of beatCalls) {
      const outcome = handleCompleteBeat(campaignId, beatCall.rawArguments, beatCompleted);
      beatCompleted = beatCompleted || outcome.completed;
      beatGated = beatGated || (outcome.completed && outcome.gated);
      beatClaimed = beatClaimed || (!outcome.completed && outcome.gated);
      beatResults.set(beatCall.id ?? "complete_beat", outcome.result);
    }
    // Whispers deliver immediately (like events); recipients are notified
    // via a contentless ephemeral, so narration never carries the secret.
    const whisperResults = new Map<string, Record<string, unknown>>();
    for (const whisperCall of whisperCalls) {
      let result: Record<string, unknown>;
      if (whisperCount >= WHISPER_CAP_PER_TURN) {
        result = { error: "Whisper limit reached for this turn." };
      } else {
        result = handleSendWhisper(campaign, turn.id, whisperCall.rawArguments, sheets, sheetsById);
        if (!("error" in result)) {
          whisperCount += 1;
          // Track which senders were actually answered so finalize() (and the
          // reply backstop) never mark an unanswered player whisper as done.
          for (const characterId of (result.whisperedCharacterIds as string[] | undefined) ?? []) {
            if (!turn.answeredWhisperCharacterIds.includes(characterId)) {
              turn.answeredWhisperCharacterIds.push(characterId);
            }
          }
        }
      }
      whisperResults.set(whisperCall.id ?? "send_whisper", result);
    }
    if (!turn.imageArgs && !heldResults.size) {
      const parsedImage = parseGenerateImageToolCall(echoedToolCalls);
      if (parsedImage?.prompt) {
        turn.imageArgs = { prompt: parsedImage.prompt, reason: parsedImage.reason };
      }
    }

    // Spotlight: hand the floor to the named characters. Not during a
    // fight: the initiative order owns the floor there, and a spotlight
    // would block the player whose turn it is (issue 17).
    if (inputCalls.length && !spotlightSet && !fightOwnsFloor(campaignId)) {
      const floorUserIds = parseSpotlightUserIds(inputCalls[0].rawArguments, sheets, sheetsById);
      if (floorUserIds) {
        const floor = {
          mode: "spotlight" as const,
          userIds: floorUserIds.userIds,
          prompt: floorUserIds.prompt,
          respondedUserIds: [],
        };
        setFloor(campaignId, floor);
        publishPersisted(campaignId, "floor_changed", { floor });
        spotlightSet = true;
      }
    }

    // What a bookkeeping call already returned above, before the follow-up
    // decision: these ran first because the beat check and the narration
    // link depend on them. Null for a call that resolves below.
    const ranAbove = (
      toolCall: { id?: string; name: string },
      inFight: boolean,
      narrateNow: boolean,
    ): Record<string, unknown> | null => {
      const heldBack = heldResults.get(toolCall as (typeof toolCalls)[number]);
      if (heldBack) {
        return heldBack;
      }
      switch (toolCall.name) {
        case "request_player_input":
          return playerInputResult(spotlightSet, inFight, narrateNow);
        case "generate_image":
          return { ok: true, note: "The picture is queued with this turn." };
        case "move_party":
        case "update_location":
          return locationResults.get(toolCall.id ?? toolCall.name) ?? { ok: true };
        case "record_event":
          return eventResults.get(toolCall.id ?? "record_event") ?? { ok: true };
        case "complete_beat":
          return beatResults.get(toolCall.id ?? "complete_beat") ?? { ok: true };
        case "recall_story":
          return recallResults.get(toolCall.id ?? "recall_story") ?? { ok: true };
        case "search_lore":
          return searchLoreResults.get(toolCall.id ?? "search_lore") ?? { ok: true };
        case "read_card":
          return readCardResults.get(toolCall.id ?? "read_card") ?? { ok: true };
        case "write_campaign_note":
          return noteResults.get(toolCall.id ?? "write_campaign_note") ?? { ok: true };
        case "send_whisper":
          return whisperResults.get(toolCall.id ?? "send_whisper") ?? { ok: true };
        case "set_npc":
          return setNpcResults.get(toolCall.id ?? "set_npc") ?? { ok: true };
        default:
          return null;
      }
    };
    // Every echoed call gets its result: a strict endpoint (OpenAI) refuses
    // a history with an unanswered tool call.
    const answerRanAbove = (inFight: boolean, narrateNow: boolean) => {
      for (const toolCall of toolCalls) {
        turn.conversation.push({
          role: "tool",
          ...(toolCall.id ? { tool_call_id: toolCall.id } : {}),
          content: JSON.stringify(
            markToolError(
              ranAbove(toolCall, inFight, narrateNow) ??
                (offersTool(tools, toolCall.name)
                  ? { ok: true }
                  : { error: `The engine has no action called "${toolCall.name}".` }),
            ),
          ),
        });
      }
    };

    // Location-only calls with narration already in hand are pure
    // bookkeeping (applied above); the turn can end without another call.
    const needsFollowUp =
      // A held move owes the table the scene where the party really is.
      heldResults.size > 0 ||
      rollCalls.length > 0 ||
      checkCalls.length > 0 ||
      hazardCalls.length > 0 ||
      petCalls.length > 0 ||
      socialRollCalls.length > 0 ||
      // Every relationship call reports an outcome (how the deed landed, a
      // yes, a refusal) the model must narrate from rather than guess at.
      relationshipCalls.length > 0 ||
      worldCalls.length > 0 ||
      mutationCalls.length > 0 ||
      encounterCalls.length > 0 ||
      restCalls.length > 0 ||
      companionCalls.length > 0 ||
      // A buff spends a slot and a split lands damage: both resolve in the
      // follow-up branch below, so without this they never ran at all.
      castBuffCalls.length > 0 ||
      splitCalls.length > 0 ||
      // The model asked for a chapter recall or lore search in order to
      // use the answer.
      recallCalls.length > 0 ||
      searchLoreCalls.length > 0 ||
      // A reply that was only a plan beside its calls told the table
      // nothing of them, whatever the turn already narrated.
      planBesideCalls ||
      ((locationCalls.length > 0 ||
        eventCalls.length > 0 ||
        whisperCalls.length > 0 ||
        noteCalls.length > 0 ||
        setNpcCalls.length > 0) &&
        !turn.narrationParts.length);

    if (!needsFollowUp) {
      saveDmTurn(turn);
      // A note to itself ("I will set the landing first") is not narration
      // and ends nothing; none of it was kept. Send the model once to do
      // what it planned and narrate. A model that plans again keeps no
      // narration, so the turn ends on the empty-turn line, not the plan.
      if (!finalCall && !planNudged && !toolCalls.length && planOnly) {
        planNudged = true;
        turn.conversation.push({ role: "assistant", content: visibleText || "" });
        turn.conversation.push({ role: "user", content: planCorrection(turn.callIndex === MAX_MODEL_CALLS - 1) });
        saveDmTurn(turn);
        continue;
      }
      // A fight announced in prose alone does not exist: no enemies, no
      // initiative, no HP. Hold the announcement back and send the model to
      // start_encounter for real; the follow-up narrates from tool results.
      if (
        !finalCall &&
        !encounterNudged &&
        !inEncounter &&
        narration &&
        turn.narrationParts[turn.narrationParts.length - 1] === narration &&
        fightAnnounced(claims)
      ) {
        encounterNudged = true;
        turn.narrationParts.pop();
        turn.conversation.push({
          role: "assistant",
          content: visibleText || "",
          tool_calls: echoedToolCalls,
        });
        answerRanAbove(fightOwnsFloor(campaignId), false);
        turn.conversation.push({ role: "user", content: FAKE_ENCOUNTER_PROMPT });
        // Saved again: the save above still carried the withheld announcement.
        saveDmTurn(turn);
        continue;
      }
      // The party walked into the next written room in prose alone, with no
      // move made and nobody having said they go: held back like the move.
      if (
        !finalCall &&
        !toldMoveNudged &&
        !inEncounter &&
        narration &&
        !locationCalls.length &&
        turn.narrationParts[turn.narrationParts.length - 1] === narration
      ) {
        const told = placeTold(campaignId, narration);
        const verdicts = told ? await moveConsent([told], narration, false) : null;
        if (told && verdicts?.[0] === "undeclared") {
          toldMoveNudged = true;
          moveHeld = true;
          turn.narrationParts.pop();
          turn.conversation.push({
            role: "assistant",
            content: visibleText || "",
            tool_calls: echoedToolCalls,
          });
          answerRanAbove(fightOwnsFloor(campaignId), false);
          turn.conversation.push({ role: "user", content: toldMovePrompt(getCurrentLocation(campaignId)?.name ?? "where they were", told) });
          saveDmTurn(turn);
          continue;
        }
      }
      // An arrival somewhere the adventure writes, told as a room the model
      // made up: the record kept the written room, so the prose would have
      // the table walk somewhere that is not there. Hold it back and send the
      // model once to tell the arrival from the text its move_party result
      // carries (src/lib/dm/written-places.ts).
      if (
        !finalCall &&
        !writtenNudged &&
        rewrittenPlaces.length > 0 &&
        narration &&
        turn.narrationParts[turn.narrationParts.length - 1] === narration
      ) {
        writtenNudged = true;
        turn.narrationParts.pop();
        turn.conversation.push({
          role: "assistant",
          content: visibleText || "",
          tool_calls: echoedToolCalls,
        });
        answerRanAbove(fightOwnsFloor(campaignId), false);
        turn.conversation.push({ role: "user", content: writtenArrivalPrompt(rewrittenPlaces) });
        saveDmTurn(turn);
        continue;
      }
      // A blow that only the prose landed did not happen either: the sheet
      // keeps its hit points while the table reads "Hit! 8 damage." (issue
      // 91). Hold it back and send the model to the tool that resolves it.
      const unrolled =
        !finalCall && !damageNudged && narration && turn.narrationParts[turn.narrationParts.length - 1] === narration
          ? unrolledFigure(claims, turn.conversation)
          : null;
      if (unrolled) {
        damageNudged = true;
        turn.narrationParts.pop();
        turn.conversation.push({
          role: "assistant",
          content: visibleText || "",
          tool_calls: echoedToolCalls,
        });
        answerRanAbove(fightOwnsFloor(campaignId), false);
        turn.conversation.push({ role: "user", content: unrolledDamagePrompt(unrolled) });
        saveDmTurn(turn);
        continue;
      }
      // A card played from the Hand as an attack or a cast that no tool
      // resolved has not happened, however the prose tells it. The prose is
      // held back and the model is sent once to the tool the card names;
      // the follow-up narrates from its result (src/lib/dm/intent-logic.ts).
      if (
        !finalCall &&
        !intentNudged &&
        card &&
        !intentAnswered(card.intent, [...calledToolNames(turn.conversation), ...toolCalls.map((toolCall) => toolCall.name)])
      ) {
        intentNudged = true;
        if (narration && turn.narrationParts[turn.narrationParts.length - 1] === narration) {
          turn.narrationParts.pop();
        }
        turn.conversation.push({
          role: "assistant",
          content: visibleText || "",
          tool_calls: echoedToolCalls,
        });
        answerRanAbove(fightOwnsFloor(campaignId), false);
        turn.conversation.push({
          role: "user",
          content: intentCorrection(card.intent, card.characterId, card.name),
        });
        saveDmTurn(turn);
        continue;
      }
      // A declared attempt the reply began and left open ("whether it is
      // disarmed remains unresolved"), or finds it hands over that no tool
      // gave: the prose is held back and the model is sent once to roll the
      // attempt, or grant the finds, and tell the moment whole from the
      // results (src/lib/dm/follow-through.ts). A move_party beside the prose
      // used to end the turn here as bookkeeping, with the roll never made.
      const nameOf = (id: string) => sheets.find((sheet) => sheet.id === id)?.name ?? "a party character";
      const openAttempts = unresolvedAttempts(claims);
      const finds = ungrantedFinds(claims, [
        ...calledToolNames(turn.conversation),
        ...toolCalls.map((toolCall) => toolCall.name),
      ]);
      const losses = unrecordedLosses(
        claims,
        [...calledToolNames(turn.conversation), ...toolCalls.map((toolCall) => toolCall.name)],
        carriedNow(campaignId),
      );
      const followThrough =
        !finalCall &&
        turn.callIndex < MAX_MODEL_CALLS - 1 &&
        narration &&
        turn.narrationParts[turn.narrationParts.length - 1] === narration
          ? !unresolvedNudged && openAttempts.length
            ? "unresolved"
            : !gainNudged && finds.length
              ? "gain"
              : !lossNudged && losses.length
                ? "loss"
                : null
          : null;
      if (followThrough) {
        if (followThrough === "unresolved") {
          unresolvedNudged = true;
        } else if (followThrough === "gain") {
          gainNudged = true;
        } else {
          lossNudged = true;
        }
        turn.narrationParts.pop();
        turn.conversation.push({
          role: "assistant",
          content: visibleText || "",
          tool_calls: echoedToolCalls,
        });
        answerRanAbove(fightOwnsFloor(campaignId), false);
        turn.conversation.push({
          role: "user",
          content:
            followThrough === "unresolved"
              ? unresolvedPrompt(openAttempts, nameOf)
              : followThrough === "gain"
                ? ungrantedPrompt(finds, nameOf)
                : unrecordedPrompt(losses, nameOf),
        });
        saveDmTurn(turn);
        continue;
      }
      // A spotlight or a question with no narration yet gets one
      // forced-narration call so the turn never lands empty. That covers a
      // question put during a fight (no spotlight is set there, the
      // initiative order owns the floor) and one naming no player's
      // character (nobody was handed the floor), which used to close the
      // turn on the empty-turn line. A reply of other calls that need no
      // follow-up (complete_beat, generate_image, a tool that does not
      // exist) and no prose ended the same way, and is narrated the same way.
      if ((spotlightSet || toolCalls.length > 0) && !turn.narrationParts.length && !finalCall) {
        turn.conversation.push({
          role: "assistant",
          content: visibleText || "",
          tool_calls: echoedToolCalls,
        });
        answerRanAbove(!spotlightSet && fightOwnsFloor(campaignId), true);
        continue;
      }
      break;
    }
    if (finalCall) {
      saveDmTurn(turn);
      break;
    }
    // Text beside an attack is withheld now, before the dice: a pc_attack
    // can park for a player's physical roll and leave the draft up for long.
    settleDraft();

    setDmStatus(campaignId, "rolling");

    // Echo the assistant turn (with its tool calls) then answer each call
    // with a tool result carrying the real dice outcome.
    turn.conversation.push({
      role: "assistant",
      content: visibleText || "",
      tool_calls: echoedToolCalls,
    });

    // The calls resolve in the order the model sent them: a Rage, a Bless or
    // a Hunter's Mark called before the attack in the same reply is on the
    // sheet when the attack reads it. Each result is marked as an argument
    // fault or a rules refusal when it is an error (src/lib/dm/tool-errors.ts).
    // A pc_attack or roll for a physical-dice player parks instead: its
    // result arrives when the turn resumes with the adjudicated roll.
    const inputInFight = !spotlightSet && fightOwnsFloor(campaignId);
    // A lone pc_attack finishes the Attack action (src/lib/dm/full-attack.ts).
    // A model that sent each swing itself is left to it, and so are a
    // player's own dice, which are rolled one at a time.
    const loneAttack = toolCalls.filter((entry) => entry.name === "pc_attack").length === 1;
    const finishAttack = (call: { name: string; rawArguments: string }, first: Record<string, unknown>) =>
      call.name === "pc_attack" && loneAttack && !first[PARKED]
        ? finishAttackAction(campaignId, call.rawArguments, first, (rawArguments) =>
            handlePcAttack(campaign, turn, strictBooleanArgs(rawArguments), sheets, sheetsById, context.realDiceUserIds, null),
          )
        : first;
    let parkedAny = false;
    for (const toolCall of toolCalls) {
      const holder = turnHolder(campaignId);
      const outcome =
        ranAbove(toolCall, inputInFight, false) ??
        (offersTool(catalogue, toolCall.name)
          ? finishAttack(toolCall, await resolveModelCall(context, turn, toolCall))
          : { error: `The engine has no action called "${toolCall.name}".` });
      // A combatant who left the fight during the call takes no turn with them.
      settleTurn(context.campaign, holder);
      if (outcome[PARKED]) {
        parkedAny = true;
        continue;
      }
      if (!("error" in outcome)) {
        accepted.add(toolCall);
      }
      turn.conversation.push({
        role: "tool",
        ...(toolCall.id ? { tool_call_id: toolCall.id } : {}),
        content: JSON.stringify(markToolError(outcome)),
      });
    }

    // The NPC, item, objective and combat tools ran after the beat check:
    // their waypoints tick now, for the next reply's checklist, and before
    // a park so a resumed turn does not lose them.
    await tickWaypointsFromCalls(campaignId, toolCalls.filter((toolCall) => !heldResults.has(toolCall)), { enemyNames: foesBefore, accepted });

    if (parkedAny) {
      // Park: the queue job ends here. Submissions resume the turn.
      turn.status = "awaiting_rolls";
      saveDmTurn(turn);
      setDmStatus(campaignId, "awaiting_rolls");
      return;
    }

    saveDmTurn(turn);
    setDmStatus(campaignId, "narrating");
  }
  settleDraft();

  // A private exchange (whispers only) is allowed to end without narration
  // (finalize() writes nothing to the table for it), so an empty reply there
  // gets no call asking for some.
  if (
    !failed &&
    !turn.narrationParts.length &&
    (finalCallLeaked || (lastReplyEmpty && !turn.playerWhisperIds.length))
  ) {
    failed = await narrateAfterToolLeak(context, turn);
  }
  let spoken: SpokenLine[] = [];
  if (!failed) {
    await ensureWhisperReplies(context, turn);
    // Last stop before the narration is persisted: cross-check the prose
    // against the outcomes this turn's tools actually resolved and against
    // the encounter as it now stands, and spend the one call held in
    // reserve for it (outside MAX_MODEL_CALLS) on a rewrite when they
    // disagree. Its reads also say who speaks the narration's lines.
    spoken = await enforceEngineBoundary(campaign, turn, sheets, partReads, turnStableTools(campaign));
    // A scene that stops with nothing to go on gets two or three choices
    // (src/lib/dm/next-steps.ts).
    const choices = turn.playerWhisperIds.length ? null : await missingChoices(campaignId, turn.narrationParts.join("\n\n"), turn);
    if (choices) {
      const last = turn.narrationParts.length - 1;
      turn.narrationParts[last] = `${turn.narrationParts[last]}\n\n${choices}`;
    }
  }
  // An enemy the story has just shown is on the party's map too, whether or
  // not the DM called reveal_enemy (src/lib/dm/reveal.ts).
  if (!failed) {
    revealTold(campaignId, turn.narrationParts.join("\n\n"));
  }
  finalize(context, turn, failed, spoken);
  if (!failed) {
    await maybeCloseChapter(campaignId, { beatCompleted, beatGated, beatClaimed });
    if (isStageEnabled(context.campaign.gameSettings.stages, "compaction")) {
      compactHistoryInBackground(campaignId);
    }
    // The world-simulation heartbeat: pure dice, sparks land in the NEXT
    // turn's prompt, so background clocks never trigger model calls.
    tickWorldState(campaignId);
  }
}

// Marks a call that parked for a player's physical dice: its tool result
// arrives when the turn resumes, so none is written now.
const PARKED = "__turnParked";

// One model call that did not run above, resolved against the engine with
// the loop's own rails: the per-turn caps, the item-approval offers, the
// companion roster refresh, and parking for physical dice. Everything else
// goes through the same dispatch the DM console uses
// (src/lib/dm/invoke-dispatch.ts), so the two callers cannot drift.
async function resolveModelCall(
  context: TurnContext,
  turn: DmTurn,
  toolCall: { id?: string; name: string; rawArguments: string },
): Promise<Record<string, unknown>> {
  const { campaign, sheets, sheetsById, realDiceUserIds } = context;
  const { name } = toolCall;
  // "false" sent as a string is false (src/lib/dm/arg-coerce.ts).
  const rawArguments = strictBooleanArgs(toolCall.rawArguments);
  // The model's damage, healing and binding conditions are the server's to
  // roll (src/lib/dm/ai-gate.ts). The encounter and mutation calls below run
  // their handlers directly, so they are held to it here, once a call is
  // past its cap (the gate may roll dice or a save the table sees); the rest
  // reach the gate in dispatchAdjudication, and are not gated twice.
  const gate = () => gateAiCall(name, rawArguments, { campaign, turn, sheetsById });
  if (ENCOUNTER_NAMES.has(name)) {
    if (turn.encounterCount >= ENCOUNTER_CAP_PER_TURN) {
      return { error: "Encounter action limit reached for this turn." };
    }
    const gated = gate();
    if ("result" in gated) {
      return gated.result;
    }
    const result = applyEncounterCall(campaign, turn, name, gated.args, sheets, sheetsById, {
      realDiceUserIds,
      toolCallId: toolCall.id ?? null,
    }).result;
    if (!("error" in result)) {
      turn.encounterCount += 1;
    }
    return result[PC_ATTACK_PARKED] ? { [PARKED]: true } : result;
  }
  // Companion recruit/dismiss resolves synchronously: the sheet, order
  // slot, and token exist before the model narrates the arrival. The shared
  // snapshot is refreshed in place so a pc_attack later in the same reply
  // resolves the new (or removed) companion.
  if (COMPANION_TOOL_NAMES.has(name)) {
    const result = applyCompanionCall(campaign, name, rawArguments, listSheets(campaign.id));
    if (!("error" in result)) {
      const fresh = listSheets(campaign.id);
      sheets.length = 0;
      sheets.push(...fresh);
      sheetsById.clear();
      for (const freshSheet of fresh) {
        sheetsById.set(freshSheet.id, freshSheet);
      }
    }
    return result;
  }
  // Stat mutations resolve synchronously under a hard per-turn cap. With
  // inventoryApprovals, item and gold changes to player characters stage as
  // offers the owning player answers.
  if (MUTATION_NAMES.has(name)) {
    if (turn.mutationCount >= MUTATION_CAP_PER_TURN) {
      return { error: "Mutation limit reached for this turn." };
    }
    const gated = gate();
    if ("result" in gated) {
      return gated.result;
    }
    const result =
      maybeProposeItemChange(campaign, turn.id, name, gated.args, sheetsById) ??
      applyDmMutation(campaign, turn.id, name, gated.args, sheets, sheetsById).result;
    if (!("error" in result)) {
      turn.mutationCount += 1;
    }
    return result;
  }
  // One request_roll for both callers (src/lib/dm/invoke-roll.ts); the
  // model's parks remember the call they answer.
  if (name === "request_roll") {
    const result = handleRequestRoll(campaign, turn, rawArguments, sheets, sheetsById, realDiceUserIds, {
      toolCallId: toolCall.id ?? null,
    });
    if (result.parked) {
      return { [PARKED]: true };
    }
    return typeof result.total === "number"
      ? { ...result, note: "Narrate this real result. Do not roll again for the same action." }
      : result;
  }
  return dispatchAdjudication(name, rawArguments, { campaign, turn, sheets, sheetsById, realDiceUserIds });
}

// Every tool the turn has called so far, from its conversation.
function calledToolNames(conversation: DmTurn["conversation"]): string[] {
  return collectExchanges(conversation).map((exchange) => exchange.name).filter(Boolean);
}

// The card behind the action this turn answers: the last player message,
// when it came from the Hand as an attack or a cast.
// The names of everything the party holds, on its sheets and in its pack.
function carriedNow(campaignId: string): string[] {
  return [
    ...listSheets(campaignId).flatMap((sheet) => sheet.equipment.map((row) => row.name)),
    ...getParty(campaignId).inventory.map((item) => item.name),
  ];
}

function cardPlayed(
  context: TurnContext,
): { intent: MessageIntent; characterId: string | null; name: string } | null {
  const last = [...listRecentMessages(context.campaign.id, 20)]
    .reverse()
    .find((message) => message.authorType !== "system");
  if (!last || last.authorType !== "player" || !last.intent || !intentNeedsTool(last.intent)) {
    return null;
  }
  const sheet = last.characterId ? context.sheetsById.get(last.characterId) : undefined;
  return { intent: last.intent, characterId: last.characterId, name: sheet?.name ?? "The player" };
}

// The last call goes out with toolChoice "none", yet some servers still
// answer it with a tool call and no text (vLLM serving gpt-oss; Ollama has
// no tool_choice at all), and the turn closed on the empty-turn line. One
// more call with no tools offered asks for the narration. The leaked calls
// never ran and are not echoed, so the history stays well-formed. The same
// call answers a turn whose last reply came back empty after its one retry.
const TOOLS_CLOSED_PROMPT =
  "[System] Tools are closed for this turn: nothing you call now will run. Narrate the moment to the table in prose, from what has already resolved, and do not describe the outcome of anything that did not. If you need something from a player, ask it in the narration.";

// Sent once a turn when a reply was only a plan. It was streamed, so it
// does not claim the players never saw it, and it leaves the table's tone
// to the system prompt. When the next call is the last one its tools are
// closed, so it does not send the model to them.
function planCorrection(toolsClosed: boolean): string {
  return `[System] That reply was a note about what you plan to do, not narration for the table. ${
    toolsClosed
      ? "Tools are closed for this turn: narrate the moment to the players from what has already resolved"
      : "Do it now: call the tools the scene needs, then narrate the moment to the players"
  }, ending on what they decide next. Never describe your own next steps to the table.`;
}

async function narrateAfterToolLeak(context: TurnContext, turn: DmTurn) {
  const { campaign, sheets } = context;
  const campaignId = campaign.id;
  const filter = createStreamingArtifactFilter();
  let shown = "";
  const shownFrom = turn.narrationParts.length;
  const batcher = createDeltaBatcher((text) => {
    shown += text;
    narrationShown(campaignId, turn.id);
    publishEphemeral(campaignId, "dm_delta", { text });
  });
  const { message, error } = await requestDmMessage(
    campaign.settings,
    [...turn.conversation, { role: "user", content: TOOLS_CLOSED_PROMPT }],
    {
      tools: [],
      // On OpenAI's own API the whole list with no tool callable, so the
      // cached start of the turn's prompt still holds.
      stableTools: turnStableTools(campaign),
      toolChoice: "none",
      harness: { campaignId, turn: true },
      thinking: false,
      onDelta: (text) => {
        const visible = filter.push(text);
        if (visible) {
          batcher.push(visible);
        }
      },
    },
  );
  batcher.push(filter.flush());
  batcher.flush();
  turn.callIndex += 1;
  if (process.env.DM_DEBUG) {
    console.log(
      `[dm-debug] tool-leak rescue: content=${JSON.stringify(String(message?.content ?? "").slice(0, 300))} error=${Boolean(error)}`,
    );
  }
  const failure = error
    ? ((await error.json().catch(() => null)) as { code?: string; error?: string } | null)
    : null;
  const prose = error ? "" : stripToolText(extractStoryText(message?.content)).trim();
  // Read for the narrator's asides like the final call: a reply that was
  // only a plan keeps nothing, and finalize writes the empty-turn line
  // rather than the plan. There is no second rescue.
  const narration = prose ? withoutAsides(prose, await readAsides(campaign, sheets, turn, prose)) : "";
  if (narration) {
    turn.narrationParts.push(narration);
  }
  saveDmTurn(turn);
  resetDraftIfWithheld(campaignId, turn, shown, shownFrom);
  // Other rescue errors retain the existing empty-turn fallback. A stopped
  // repetition is different: the model produced a harmful partial stream,
  // so finalize must leave this turn failed and available for retry. (A
  // loop in the narration comes back as its first copy, since this call may
  // only narrate; the error is a loop with nothing to keep, inside the
  // model's reasoning.)
  return failure?.code === "stream_repetition"
    ? failure.error || "The model repeated its narration and this turn was stopped."
    : "";
}

// Guarantees every private player message this turn carried gets a private
// reply. The model often narrates instead of calling send_whisper (or does
// nothing), which used to silently consume the message; here we nudge it once
// with an explicit whisper prompt, then fall back to a canned whisper so the
// player is never left in silence.
async function ensureWhisperReplies(context: TurnContext, turn: DmTurn) {
  if (!turn.playerWhisperIds.length) {
    return;
  }
  const { campaign, sheets, sheetsById } = context;
  const pending = listPendingPlayerWhispers(campaign.id).filter((whisper) =>
    turn.playerWhisperIds.includes(whisper.id),
  );
  const unanswered = () =>
    pending.filter(
      (whisper) =>
        whisper.characterId && !turn.answeredWhisperCharacterIds.includes(whisper.characterId),
    );
  if (!unanswered().length) {
    return;
  }

  // One forced follow-up call: name the messages still owed a reply and ask
  // for send_whisper explicitly. toolChoice stays "auto" (the llama.cpp /v1
  // path only exercises auto/none) with a strong nudge instead.
  const owed = unanswered()
    .map((whisper) => `- ${whisper.characterName}: "${whisper.content}"`)
    .join("\n");
  const { message } = await requestDmMessage(
    campaign.settings,
    [
      ...turn.conversation,
      {
        role: "user",
        content: `[System] You have not yet privately answered these player messages. Reply to each one now using the send_whisper tool addressed to that character. Refuse any out-of-character request for levels, XP, perks, items, or abilities in-fiction, but resolve legitimate secret actions. Do not narrate anything to the shared table.\n${owed}`,
      },
    ],
    { tools: [sendWhisperTool], stableTools: turnStableTools(campaign), toolChoice: "auto", thinking: true },
  );
  const headerSalvage = salvageHeaderToolCalls(extractReplyText(message?.content), [sendWhisperTool]);
  const xmlSalvage = salvageXmlToolCalls(headerSalvage.text);
  const jsonSalvage = salvageJsonToolCalls(xmlSalvage.text, [sendWhisperTool]);
  const salvage = salvageTextualToolCalls(extractStoryText(jsonSalvage.text));
  const whisperCalls = [
    ...extractToolCalls(message?.tool_calls),
    ...headerSalvage.calls,
    ...xmlSalvage.calls,
    ...jsonSalvage.calls,
    ...salvage.calls,
  ].filter((toolCall) => toolCall.name === "send_whisper");
  for (const whisperCall of whisperCalls) {
    const result = handleSendWhisper(
      campaign,
      turn.id,
      whisperCall.rawArguments,
      sheets,
      sheetsById,
    );
    if (!("error" in result)) {
      for (const characterId of (result.whisperedCharacterIds as string[] | undefined) ?? []) {
        if (!turn.answeredWhisperCharacterIds.includes(characterId)) {
          turn.answeredWhisperCharacterIds.push(characterId);
        }
      }
    }
  }

  // Anyone still unanswered gets a deterministic fallback whisper so the
  // private line never goes silent.
  for (const whisper of unanswered()) {
    if (!whisper.characterId) {
      continue;
    }
    deliverWhisper(
      campaign.id,
      turn.id,
      [
        {
          userId: whisper.userId,
          characterId: whisper.characterId,
          characterName: whisper.characterName,
        },
      ],
      FALLBACK_WHISPER_MESSAGE,
    );
    turn.answeredWhisperCharacterIds.push(whisper.characterId);
  }
  saveDmTurn(turn);
}

// request_player_input: hands the floor to named players and waits for them.
// Exported for the adjudication façade, which is why the parsing lives in
// parseSpotlightUserIds rather than inline in the turn loop: the AI sets this
// spotlight from a tool call and a person sets the same one from the console,
// and they must land on the identical floor state.
export function handleRequestPlayerInput(
  campaign: Campaign,
  rawArguments: string,
  sheets: CharacterSheet[],
  sheetsById: Map<string, CharacterSheet>,
): Record<string, unknown> {
  // Initiative owns the floor while a fight runs, exactly as the floor route
  // refuses there. Handing it to someone out of turn would break the order.
  if (fightOwnsFloor(campaign.id)) {
    return { error: "The initiative order has the floor while the fight runs." };
  }
  const parsed = parseSpotlightUserIds(rawArguments, sheets, sheetsById);
  if (!parsed) {
    return { error: "Name at least one player character to give the floor to." };
  }
  const floor = {
    mode: "spotlight" as const,
    userIds: parsed.userIds,
    prompt: parsed.prompt,
    respondedUserIds: [],
  };
  setFloor(campaign.id, floor);
  publishPersisted(campaign.id, "floor_changed", { floor });
  return { ok: true, waitingOn: parsed.userIds.length };
}

// record_event: a lasting milestone on the character's permanent record
// (feeds the profile "story so far" and future GAME STATE blocks).
// Exported for the adjudication façade (src/lib/dm/invoke.ts): a human DM
// records the same milestones through the same path the model uses.
export function handleRecordEvent(
  campaign: Campaign,
  rawArguments: string,
  sheets: CharacterSheet[],
  sheetsById: Map<string, CharacterSheet>,
): Record<string, unknown> {
  let args: { characterId?: unknown; kind?: unknown; summary?: unknown };
  try {
    args = JSON.parse(rawArguments || "{}");
  } catch {
    return { error: "Invalid arguments." };
  }
  const sheet = resolveSheetRef(
    typeof args.characterId === "string" ? args.characterId : undefined,
    sheets,
    sheetsById,
  );
  if (!sheet) {
    return { error: "Unknown characterId; use one from GAME STATE." };
  }
  // Unknown kinds fall back to "story" instead of erroring: a milestone is
  // always worth recording under some kind.
  const kind = normalizeEventKind(args.kind, CHARACTER_EVENT_KINDS) as CharacterEventKind;
  const summary = String(args.summary ?? "").trim().slice(0, 300);
  if (!summary) {
    return { error: "record_event needs a one-sentence summary." };
  }
  if (hasRecentIdenticalEvent(sheet.id, summary)) {
    return { ok: true, note: "Already recorded." };
  }
  const event = insertCharacterEvent({
    libraryCharacterId: sheet.libraryCharacterId,
    campaignCharacterId: sheet.id,
    campaignId: campaign.id,
    seq: allocateSeq(campaign.id),
    kind,
    summary,
  });
  publishPersisted(campaign.id, "character_event", { event, characterName: sheet.name });
  return { ok: true };
}

// move_party while a fight is open, to somewhere other than where it is:
// the refusal that sends the model to close it first, or null.
export function openFightRefusal(campaignId: string, rawArguments: string): string | null {
  const encounter = getActiveEncounter(campaignId);
  if (!encounter) {
    return null;
  }
  let name = "";
  try {
    const args = JSON.parse(rawArguments || "{}") as { name?: unknown };
    name = typeof args.name === "string" ? args.name.trim() : "";
  } catch {
    return null;
  }
  const here = getCurrentLocation(campaignId);
  if (!name || (here && here.name.trim().toLowerCase() === name.toLowerCase())) {
    return null;
  }
  const standing = listEnemies(encounter.id)
    .filter((enemy) => enemy.status === "alive")
    .map((enemy) => enemy.displayName);
  const who = standing.length
    ? `${standing.length} ${standing.length === 1 ? "enemy is" : "enemies are"} still in it (${standing.slice(0, 6).join(", ")})`
    : "no enemy is standing, but it was never closed";
  return `A fight is still open here: ${who}. XP is paid only when the fight closes, so close it before the party moves on, in this same reply: enemy_flees for each enemy that ran, swam or slipped away, or end_encounter with how it ended (victory if they are beaten or gave up, truce, party_fled if the party is the one leaving). Then call move_party again.`;
}

// move_party / update_location: record the structured area state, keep the
// campaign scene in sync, and kick off a map render when vision allows.
// Exported for the adjudication façade (src/lib/dm/invoke.ts).
//
// picturesAvailable is the caller's answer to imagesAvailable(), asked before
// the call because this bookkeeping stays synchronous. A server whose setup
// said "no pictures" still has ComfyUI as its fallback backend, so without it
// every new area queued a map that could only fail, in front of the table.
export function handleLocationCall(
  campaign: Campaign,
  toolName: string,
  rawArguments: string,
  picturesAvailable: boolean,
): Record<string, unknown> {
  let args: {
    name?: unknown;
    layoutDescription?: unknown;
    connections?: unknown;
    visionClear?: unknown;
    scene?: unknown;
  };
  try {
    args = JSON.parse(rawArguments || "{}");
  } catch {
    return { error: "Invalid arguments." };
  }
  const beds = sceneIds();
  if (args.scene !== undefined && !beds.includes(String(args.scene))) {
    return { error: `Unknown scene "${String(args.scene)}"; use one of: ${beds.join(", ")}.` };
  }
  const scene = args.scene === undefined ? undefined : String(args.scene);
  const layoutDescription =
    typeof args.layoutDescription === "string" ? args.layoutDescription : undefined;
  const connections = Array.isArray(args.connections)
    ? args.connections.map(String).slice(0, 12)
    : undefined;
  const visionClear = args.visionClear === true;

  let location;
  let previousLayout = "";
  let movedToNewLocation = false;
  // A return that left out the layout, as the location rule asks, to a place
  // that has one on record: the model is told how the place was left, since
  // away from it GAME STATE shows only the current place's layout and its
  // narration of the return would otherwise invent the room anew. (A place
  // known only as somebody's route has a row but no layout yet.)
  let returnedTo = false;
  // A place the adventure writes keeps its text whatever layout the model
  // passed (upsertCurrentLocation): the first time the party gets there the
  // model is handed that text to narrate from, and a layout it passed that
  // is a different room altogether is flagged, so advance() can send it back
  // once to narrate the room the adventure wrote (src/lib/db/written-layout.ts).
  let writtenArrival = false;
  let writtenSetAside = false;
  let writtenRewrite = false;
  let writtenReturn = false;
  let writtenUpdate = false;
  let knownArrival = false;
  if (toolName === "move_party") {
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (!name) {
      return { error: "move_party needs a location name." };
    }
    const previous = getCurrentLocation(campaign.id);
    const onRecord = getLocationByName(campaign.id, name);
    location = upsertCurrentLocation({
      campaignId: campaign.id,
      name,
      layoutDescription,
      connections,
    });
    movedToNewLocation = !previous || previous.id !== location.id;
    const sameRow = onRecord?.id === location.id;
    const written = sameRow ? onRecord.writtenLayout.trim() : "";
    const passed = layoutDescription?.trim() ?? "";
    writtenSetAside = Boolean(written && passed);
    writtenArrival = Boolean(written && movedToNewLocation && !onRecord?.visited);
    writtenRewrite = writtenArrival && Boolean(passed) && !followsWritten(passed, written);
    writtenReturn = Boolean(written && movedToNewLocation && onRecord?.visited);
    returnedTo =
      movedToNewLocation &&
      sameRow &&
      Boolean(onRecord?.visited) &&
      onRecord.layoutDescription.trim() !== "" &&
      (!passed || Boolean(written));
    // A first visit, with no layout, to somewhere only named so far with a
    // line on record (an imported map's town): the model is handed the line.
    knownArrival =
      movedToNewLocation && sameRow && !onRecord?.visited && !written && !passed && onRecord.layoutDescription.trim() !== "";
    // A place the party has never been: its name goes up on every screen,
    // full screen, as a chapter's does (build 38).
    if (movedToNewLocation && !onRecord?.visited) {
      publishTitleCard(campaign.id, { title: location.name.slice(0, 60), tone: "gold" });
    }
    // Somewhere unwritten, with the world simulation on, gets its people
    // before the model narrates it (docs/vtt-parity-implementation-plan.md
    // 12.1). Anywhere already peopled is left as it was.
    if (movedToNewLocation && campaign.gameSettings.worldSimulation && !location.layoutDescription.trim() && !placeIsWritten(campaign, location)) {
      populateSettlement(campaign, location, {});
      location = getCurrentLocation(campaign.id) ?? location;
    }
    // Keep the old area linked to the new one so routes stay consistent.
    if (previous && previous.id !== location.id) {
      const merged = withNewNames(location.connections, [previous.name]);
      if (merged.length !== location.connections.length) {
        location =
          updateCurrentLocationDetails(campaign.id, { connections: merged }) ?? location;
      }
    }
    setCampaignScene(campaign.id, location.name);
  } else {
    previousLayout = getCurrentLocation(campaign.id)?.layoutDescription ?? "";
    location = updateCurrentLocationDetails(campaign.id, { layoutDescription, connections });
    if (!location) {
      return { error: "No current location; call move_party first." };
    }
    writtenUpdate = location.writtenLayout.trim() !== "" && layoutDescription !== undefined;
  }

  // The kind of place is its sound: stored as the place's bed, so the
  // battle map and the stand-in picture read the same value.
  if (scene !== undefined) {
    const ambience = { bed: scene, music: location.ambience?.music ?? "" };
    setLocationLinks(location.id, { ambience });
    location = { ...location, ambience };
  }

  publishPersisted(campaign.id, "location_updated", { location });

  // The place is what the room should be hearing, so a DM who never touches
  // the sound controls still gets a cave that sounds like one; a held layer
  // and a table with scene following switched off are both left alone
  // inside the helper.
  followSceneAmbience(campaign, location.ambience?.bed || null);

  // Render when the area has no map yet, or when an update materially
  // changed the recorded layout.
  const layoutRevised =
    toolName === "update_location" && location.layoutDescription !== previousLayout;
  const mapEnqueued =
    visionClear &&
    campaign.gameSettings.mapsEnabled &&
    picturesAvailable &&
    imageProducerReady(campaign.settings) &&
    (!location.mapImage || layoutRevised);
  if (mapEnqueued) {
    void enqueueLocationMap(campaign, location.id);
  }

  const recorded = location.layoutDescription.trim();
  let note = "Recorded. Continue the scene.";
  if (writtenArrival) {
    note = `Recorded. ${location.name} is written by the adventure${writtenSetAside ? ", so the layout you passed was set aside" : ""}. ${WRITTEN_ARRIVAL_CUE} ${recorded} Continue the scene.`;
  } else if (writtenReturn && recorded) {
    note = `Recorded. The party is back at ${location.name}, which the adventure writes${writtenSetAside ? " (the layout you passed was set aside)" : ""}. ${WRITTEN_ARRIVAL_CUE} ${recorded} Continue the scene.`;
  } else if (returnedTo && recorded) {
    note = `Recorded. The party is back at ${location.name}, as it was left: ${recorded} Continue the scene.`;
  } else if (knownArrival && recorded) {
    note = `Recorded. On record for ${location.name}: ${recorded} Continue the scene.`;
  } else if (writtenUpdate) {
    note = "Recorded after the adventure's own text for this place, which stays as written. Continue the scene.";
  }
  return {
    ok: true,
    location: location.name,
    note,
    // Consumed by advance() as the chapter-break and inline-map signals,
    // then stripped before the result reaches the model.
    ...(movedToNewLocation
      ? {
          movedToNewLocation: true,
          _locationId: location.id,
          _mapAvailable: mapEnqueued || Boolean(location.mapImage),
        }
      : {}),
    // Consumed by advance(), which decides whether the reply told the room
    // from its text, then stripped (a person's invoke strips it too).
    ...((writtenArrival || writtenReturn) && toolName === "move_party"
      ? {
          _written: {
            name: location.name,
            text: location.writtenLayout,
            firstVisit: writtenArrival,
            mismatch: writtenRewrite,
          } satisfies WrittenMove,
        }
      : {}),
  };
}

// A move into a written place, as handleLocationCall reports it to advance().
type WrittenMove = { name: string; text: string; firstVisit: boolean; mismatch: boolean };

function parseSpotlightUserIds(
  rawArguments: string,
  sheets: CharacterSheet[],
  sheetsById: Map<string, CharacterSheet>,
): { userIds: string[]; prompt: string } | null {
  try {
    const parsed = JSON.parse(rawArguments || "{}") as {
      characterIds?: unknown;
      prompt?: unknown;
    };
    const ids = Array.isArray(parsed.characterIds) ? parsed.characterIds.map(String) : [];
    const userIds = [
      ...new Set(
        ids
          .map((requested) => resolveSheetRef(requested, sheets, sheetsById))
          // A spotlight on an AI companion would hand the floor to a user
          // nobody controls and freeze the table; only humans get it.
          .filter((sheet): sheet is CharacterSheet => sheet !== null && !sheet.isCompanion)
          .map((sheet) => sheet.userId),
      ),
    ];
    return userIds.length ? { userIds, prompt: String(parsed.prompt ?? "") } : null;
  } catch {
    return null;
  }
}

// What request_player_input reports back. Only a spotlight hands the floor
// over; in a fight the initiative order keeps the floor, and a call naming
// no player's character hands it to nobody. In every case the question
// reaches the table only if the narration asks it: the spotlight's card
// above the message box, which used to show the prompt, is gone (build 28,
// FloorBanners.tsx).
function playerInputResult(
  spotlightSet: boolean,
  inFight: boolean,
  narrateNow: boolean,
): { ok: boolean; note: string } {
  const stop = narrateNow ? " Narrate the moment and stop." : "";
  if (spotlightSet) {
    return {
      ok: true,
      note: narrateNow
        ? "The floor is theirs. The table does not show your prompt: narrate the moment, ask the question in it, and stop."
        : "The floor is theirs. The table does not show your prompt, so your narration carries the question.",
    };
  }
  if (inFight) {
    return {
      ok: true,
      note: `The initiative order keeps the floor and nobody sees this prompt: put the question in your narration.${stop}`,
    };
  }
  return {
    ok: false,
    note: `No player's character was named (AI companions never take the floor), so nobody sees this prompt: put the question in your narration.${stop}`,
  };
}

// The last thing a player said and what their sheet can cast, so an empty
// turn can tell them what their message was missing (src/lib/dm/empty-turn.ts).
function emptyTurnPlayer(context: TurnContext): EmptyTurnPlayer | null {
  const last = [...listRecentMessages(context.campaign.id, 20)]
    .reverse()
    .find((message) => message.authorType !== "system");
  if (!last || last.authorType !== "player") {
    return null;
  }
  const sheet = last.characterId ? context.sheetsById.get(last.characterId) : undefined;
  const casting = sheet?.spellcasting ?? null;
  return {
    text: last.content,
    spells: casting
      ? [...allSpellNames(casting), ...(casting.pending ?? []), ...(casting.spellbook ?? [])]
      : [],
    levelOf: (spell) =>
      spellLevelOf(spell) ?? findSpellByName(spell, spellAuthorsFor(context.campaign))?.level ?? null,
    notReady: (spell) => notReadyReason(casting, spell),
  };
}

// A turn that could not finish: the "DM ran into a problem" notice, and the
// row parked as failed with its conversation intact. `claimed` is the place
// a player's reply made the narration take, when one did
// (src/lib/dm/narration-slot.ts). Also what a starting server writes for a
// turn the last process was running when it stopped
// (src/lib/dm/restart-recovery.ts).
export function haltDmTurn(campaignId: string, turn: DmTurn, failed: string, claimed: number | null = null) {
  const seq = claimed ?? allocateSeq(campaignId);
  const message = insertCampaignMessage({
    campaignId,
    seq,
    authorType: "system",
    glyph: "cue-bell",
    content: `${DM_HALTED_PREFIX}${failed}`,
    // Link the notice to the halted turn so the lead can retry it from its
    // persisted conversation (src/lib/dm/retry-turn.ts) instead of retyping
    // the action, which would duplicate it in the transcript.
    dmTurnId: turn.id,
  });
  publishWithSeq(campaignId, claimed === null ? seq : allocateSeq(campaignId), "message_added", { message });
  setDmStatus(campaignId, "idle");
  turn.status = "failed";
  saveDmTurn(turn);
}

function finalize(context: TurnContext, turn: DmTurn, failed: string, spoken: readonly SpokenLine[]) {
  const campaignId = context.campaign.id;
  // The place a player's reply made this narration take, if one arrived
  // while it was on screen (src/lib/dm/narration-slot.ts). The message sits
  // in that slot; its event still takes a fresh seq, since every client has
  // already seen events past the slot and would drop an older one.
  const claimed = takeNarrationSeq(campaignId, turn.id);

  if (failed) {
    haltDmTurn(campaignId, turn, failed, claimed);
    return;
  }

  // Mark a player whisper answered only when its sender actually received a
  // reply this turn (ensureWhisperReplies guarantees one, real or fallback),
  // or when it is unanswerable (its character is gone). A whisper with no
  // reply stays pending so the next turn retries instead of it vanishing.
  // Failed turns return above, so they stay pending too.
  if (turn.playerWhisperIds.length) {
    const answeredWhisperIds = listPendingPlayerWhispers(campaignId)
      .filter(
        (whisper) =>
          turn.playerWhisperIds.includes(whisper.id) &&
          (!whisper.characterId ||
            turn.answeredWhisperCharacterIds.includes(whisper.characterId)),
      )
      .map((whisper) => whisper.id);
    markPlayerWhispersAnswered(answeredWhisperIds, turn.id);
  }

  // A purely private exchange (whispers in, send_whisper out, no narration,
  // no rolls) writes nothing to the shared chat; the fallback line below
  // would leak that a secret exchange happened at all.
  if (turn.playerWhisperIds.length && !turn.narrationParts.join("").trim() && !turn.rollIds.length) {
    if (claimed !== null) {
      // Nothing takes the slot a player's message reserved; the draft
      // bubble stops pointing at it.
      publishEphemeral(campaignId, "dm_draft_seq", { seq: null });
    }
    setDmStatus(campaignId, "idle");
    turn.status = "done";
    saveDmTurn(turn);
    return;
  }

  // Persist the turn: narration segments joined, roll markers appended so
  // the UI renders dice cards inline between narration and interpretation.
  const narrationParts = turn.narrationParts;
  let content = narrationParts.join("\n\n").trim();
  if (!content) {
    // A refused player action says why instead of the bare fallback line.
    content = emptyTurnLine(turn.conversation, emptyTurnPlayer(context));
  }
  if (turn.rollIds.length && narrationParts.length > 1) {
    const lastPart = narrationParts[narrationParts.length - 1];
    const earlier = narrationParts.slice(0, -1).join("\n\n");
    content = `${earlier}\n\n${turn.rollIds.map((id) => `[roll:${id}]`).join("\n")}\n\n${lastPart}`;
  } else if (turn.rollIds.length) {
    content = `${turn.rollIds.map((id) => `[roll:${id}]`).join("\n")}\n\n${content}`;
  }

  const imageEnabled =
    context.campaign.settings.imageGenerationEnabled && context.campaign.settings.autoImages;
  const seq = claimed ?? allocateSeq(campaignId);
  const message = insertCampaignMessage({
    campaignId,
    seq,
    authorType: "dm",
    content,
    imageRequest:
      imageEnabled && turn.imageArgs?.prompt
        ? {
            needed: true,
            prompt: turn.imageArgs.prompt,
            mode: context.campaign.settings.imageMode,
            backend: context.campaign.settings.imageBackend,
            aspect: context.campaign.settings.aspect,
            reason: turn.imageArgs.reason,
            characterIds: [],
          }
        : undefined,
    locationId: turn.locationId ?? undefined,
    // Links the narration back to the conversation it came from so the lead
    // can reroll its prose (src/lib/dm/renarrate.ts) without re-running the
    // turn's tools.
    dmTurnId: turn.id,
    speech: modelTextLines(context.campaign, content, spoken),
  });
  publishWithSeq(campaignId, claimed === null ? seq : allocateSeq(campaignId), "message_added", { message });
  setDmStatus(campaignId, "idle");

  announceAdventureOver(context.campaign);

  // Combat bookkeeping: if the current PC's turn was adjudicated, hand the
  // initiative pointer to the next living PC now, after the narration
  // landed, so the server's next-turn note follows it in the transcript.
  // Runs before the hold below so a hold wraps the NEW turn's floor.
  advanceAfterTurn(context.campaign, turn);

  // Held responses: after a successful narration the table is locked for
  // discussion until the lead releases. A spotlight set this turn becomes
  // the floor that takes effect on release.
  if (context.campaign.gameSettings.holdSubmissions) {
    const current = getFloor(campaignId);
    if (current.mode !== "hold") {
      const held = { mode: "hold" as const, next: current };
      setFloor(campaignId, held);
      publishPersisted(campaignId, "floor_changed", { floor: held });
    }
  }

  if (message.imageRequest && imageProducerReady(context.campaign.settings)) {
    void fulfillAutoImage(campaignId, message.id, message.imageRequest, context.campaign.settings);
  }
  if (context.campaign.gameSettings.ttsEnabled) {
    void enqueueNarrationAudio(
      campaignId,
      message.id,
      content,
      message.speech,
      context.campaign.gameSettings,
    );
  }

  turn.status = "done";
  saveDmTurn(turn);
}
