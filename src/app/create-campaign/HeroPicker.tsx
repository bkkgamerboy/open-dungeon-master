"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { chip, chipOn, chipRow } from "@/app/workshop/kit";
import { FieldLabel } from "@/app/create-campaign/fields";
import type { StepProps } from "@/app/create-campaign/draft";
import { ui } from "@/lib/ui";

// The heroes this campaign starts with, ticked from the library while it is
// being made (build 45). Without this the wizard ended at a table with nobody
// at it, and each hero had to be fetched from another screen.

export type DraftHero = { id: string; name: string; level: number; role: "player" | "companion" };
type LibraryHero = { id: string; name: string; level: number; class: string; role?: string };

const MOST_COMPANIONS = 4;

export function HeroPicker({ draft, patch }: Pick<StepProps, "draft" | "patch">) {
  const [library, setLibrary] = useState<LibraryHero[]>([]);
  useEffect(() => {
    let live = true;
    fetch("/api/characters")
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (live && Array.isArray(data?.characters)) setLibrary(data.characters);
      })
      .catch(() => {
        // The heroes can still be added at the table.
      });
    return () => {
      live = false;
    };
  }, []);

  if (!library.length) return null;

  const toggle = (hero: LibraryHero) => {
    const role = hero.role === "companion" ? ("companion" as const) : ("player" as const);
    const heroes = draft.heroes.some((entry) => entry.id === hero.id)
      ? draft.heroes.filter((entry) => entry.id !== hero.id)
      : [...draft.heroes, { id: hero.id, name: hero.name, level: hero.level, role }];
    const played = heroes.filter((entry) => entry.role === "player").length;
    const allies = heroes.length - played;
    patch({
      heroes,
      // The table is set up to seat them: their level, room for the allies,
      // and more than one hero to a player when more than one is ticked.
      ...(heroes.length ? { startingLevel: Math.max(...heroes.map((entry) => entry.level)) } : {}),
      ...(played > 1 && draft.multiCharacter === "off" ? { multiCharacter: "all_active" as const } : {}),
      ...(allies ? { companions: "full" as const, maxCompanions: Math.min(MOST_COMPANIONS, Math.max(draft.maxCompanions, allies)) } : {}),
    });
  };

  return (
    <div>
      <FieldLabel className="mb-1 block">Your heroes</FieldLabel>
      <ul className={chipRow}>
        {library.map((hero) => {
          const on = draft.heroes.some((entry) => entry.id === hero.id);
          return (
            <li key={hero.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(hero)}
                className={cn(ui.btnSmall, chip, "min-h-10 rounded-full normal-case", on ? chipOn : "text-stone-400")}
              >
                {hero.name} · {hero.class} {hero.level}
                {hero.role === "companion" ? " · ally" : ""}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-xs text-stone-500">
        {draft.heroes.length
          ? `They join as the campaign is made, and it starts at level ${draft.startingLevel}. Heroes who have travelled before bring their party's vault and pack; a new party starts with its own.`
          : "Tick who is playing, or leave it and choose at the table."}
      </p>
    </div>
  );
}

// Seats the ticked heroes once the campaign exists. Answers the ones that
// could not join, with the server's reason.
export async function seatHeroes(campaignId: string, heroes: DraftHero[]): Promise<string[]> {
  const refused: string[] = [];
  // One at a time: the first hero takes the player's seat.
  for (const hero of [...heroes].sort((a, b) => Number(a.role === "companion") - Number(b.role === "companion"))) {
    const door = hero.role === "companion" ? "companions/create" : "sheet";
    try {
      const response = await fetch(`/api/campaigns/${campaignId}/${door}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ libraryCharacterId: hero.id }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        refused.push(`${hero.name}: ${data.error || "could not join."}`);
      }
    } catch {
      refused.push(`${hero.name}: the server could not be reached.`);
    }
  }
  return refused;
}
