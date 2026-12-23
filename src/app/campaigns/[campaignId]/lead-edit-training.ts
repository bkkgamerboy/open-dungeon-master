import { expertiseSlotsFor, isThievesTools, THIEVES_TOOLS } from "@/lib/srd/features";
import { KNOWN_TOOLS } from "@/lib/srd/feat-grant-text";
import type { Proficiencies } from "@/lib/schemas/sheet";

// The rules behind the Adjust dialog's Training section, apart from the
// screen so a test can ask them.

// What expertise may go on, how many picks there are, and those made. The
// count is the classes' own, or what the sheet already held when that is
// more (a feat's pick, Skill Expert).
export function expertiseChoices(
  training: Proficiencies,
  classes: Array<{ id: string; level: number }>,
  original: string[],
): { options: string[]; slots: number; picked: string[] } {
  const picked = training.expertise ?? [];
  const rogue = classes.some((entry) => entry.id.toLowerCase() === "rogue");
  const options = [...training.skills];
  if (rogue && training.tools.some(isThievesTools)) {
    options.push(picked.find(isThievesTools) ?? THIEVES_TOOLS);
  }
  // Anything held that is on neither list stays visible, so it can be let go.
  options.push(...picked.filter((entry) => !options.includes(entry)));
  const earned = classes.reduce((sum, entry) => sum + expertiseSlotsFor(entry.id.toLowerCase(), entry.level), 0);
  return { options, slots: Math.min(6, Math.max(earned, original.length)), picked };
}

export function toolsToAdd(held: string[]): string[] {
  const have = new Set(held.map((tool) => tool.toLowerCase()));
  return KNOWN_TOOLS.filter((tool) => !have.has(tool.toLowerCase())).sort((a, b) => a.localeCompare(b));
}

// A tool let go takes the expertise in it along.
export function withoutTool(training: Proficiencies, tool: string): Proficiencies {
  const wanted = tool.toLowerCase();
  return {
    ...training,
    tools: training.tools.filter((entry) => entry !== tool),
    expertise: (training.expertise ?? []).filter(
      (entry) => entry.toLowerCase() !== wanted && !(isThievesTools(entry) && isThievesTools(tool)),
    ),
  };
}
