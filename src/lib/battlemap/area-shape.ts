// The shape an instant area spell or ability prints, read from its text.
// Pure, so the Hand draws the same area the engine judges (hand-area.ts,
// src/lib/dm/aoe-shape.ts).

export type AreaShape = {
  shape: "sphere" | "cube" | "cone" | "line" | "cylinder";
  feet: number;
  // The area starts at the caster (a Self spell, a breath weapon).
  self: boolean;
};

// The area a spell or an ability's text prints: "a 20-foot-radius sphere",
// "a 15-foot cone", "a line 100 feet long and 5 feet wide", "a 10-foot-radius,
// 40-foot-high cylinder", "Self (15-foot cube)".
export function areaShapeFromText(text: string, rangeText = ""): AreaShape | null {
  const all = `${rangeText} ${text}`;
  const self = /\bself\b/i.test(rangeText) || /\b(?:exhales?|breath|from you|originat\w* from you|you (?:emit|unleash|send))\b/i.test(text);
  const radius = /(\d+)-foot[- ]radius(?:,?\s*\d+-foot[- ]high)?\s+(sphere|cylinder)/i.exec(all);
  if (radius) {
    return { shape: radius[2].toLowerCase() as AreaShape["shape"], feet: Number(radius[1]), self };
  }
  const sized = /(\d+)-foot[- ](cube|cone|line|sphere|cylinder)/i.exec(all);
  if (sized) {
    return { shape: sized[2].toLowerCase() as AreaShape["shape"], feet: Number(sized[1]), self: self || sized[2].toLowerCase() === "cone" };
  }
  const line = /\bline\s+(\d+)\s+feet\s+long/i.exec(all);
  if (line) {
    return { shape: "line", feet: Number(line[1]), self: true };
  }
  return null;
}

// The SRD's instant blasts, for a server with no content pack to read the
// text from. Lasting areas are laid on the board by their zone rows.
export const SRD_AREAS: Record<string, AreaShape> = {
  "burning hands": { shape: "cone", feet: 15, self: true },
  "color spray": { shape: "cone", feet: 15, self: true },
  thunderwave: { shape: "cube", feet: 15, self: true },
  shatter: { shape: "sphere", feet: 10, self: false },
  fireball: { shape: "sphere", feet: 20, self: false },
  "lightning bolt": { shape: "line", feet: 100, self: true },
  fear: { shape: "cone", feet: 30, self: true },
  "hypnotic pattern": { shape: "cube", feet: 30, self: false },
  sleep: { shape: "sphere", feet: 20, self: false },
  slow: { shape: "cube", feet: 40, self: false },
  "faerie fire": { shape: "cube", feet: 20, self: false },
  "ice storm": { shape: "cylinder", feet: 20, self: false },
  "cone of cold": { shape: "cone", feet: 60, self: true },
  "flame strike": { shape: "cylinder", feet: 10, self: false },
  "circle of death": { shape: "sphere", feet: 60, self: false },
  "delayed blast fireball": { shape: "sphere", feet: 20, self: false },
  "prismatic spray": { shape: "cone", feet: 60, self: true },
  sunburst: { shape: "sphere", feet: 60, self: false },
  "destructive wave": { shape: "sphere", feet: 30, self: true },
};

// Spells whose caster picks who in the area is struck: the squares alone do
// not say who is caught. The words must be about creatures: the content pack's
// Fireball goes off at "a point you choose", which is only where, and read as
// a choice of targets it burned nobody but the one named (build 46).
export const CHOOSES_TARGETS =
  /\b(?:creatures?|targets?|enem(?:y|ies)|allies|ones?|those)\s+(?:of your choice|(?:that |whom? )?you choose|you can see (?:of your choice|within))|\b(?:choose|designate) (?:up to |any number of |any |which |one or more )\w*\s*(?:creatures?|targets?)|\bcreatures? (?:other than you )?of your choice\b/i;
