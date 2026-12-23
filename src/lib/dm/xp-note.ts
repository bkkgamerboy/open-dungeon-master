import { XP_THRESHOLDS } from "@/lib/srd";

// The line the chat shows when experience is awarded: who, how much, and how
// far the next level is. `heroes` carry the XP they had before it.
export function xpNote(heroes: Array<{ name: string; xp: number; level: number }>, amount: number): string {
  const names = heroes.map((hero) => hero.name);
  const who = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
  const verb = names.length > 1 ? "each gain" : "gains";
  const toGo = heroes.map((hero) => {
    const next = XP_THRESHOLDS[hero.level];
    return next === undefined ? null : { level: hero.level + 1, left: Math.max(0, next - hero.xp - amount) };
  });
  const same = toGo[0] && toGo.every((entry) => entry && entry.level === toGo[0]!.level && Math.abs(entry.left - toGo[0]!.left) < 10);
  const line = `${who} ${verb} ${amount.toLocaleString("en-US")} XP.`;
  if (!same || !toGo[0]) {
    return line;
  }
  const { level } = toGo[0];
  const left = Math.max(...toGo.map((entry) => entry!.left));
  return left > 0 ? `${line} ${left.toLocaleString("en-US")} to go for level ${level}.` : `${line} That is enough for level ${level}.`;
}
