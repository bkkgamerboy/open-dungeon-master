"use client";

import { Info } from "lucide-react";
import { Sheet } from "@/components/ui/Sheet";
import { cn } from "@/lib/cn";
import type { HandCard, SpellFact } from "@/lib/battlemap/hand";

// The whole text of a spell in the hand, a tap away in the middle of a fight
// (build 45): the card shows two lines of it. The button only opens the
// words; nothing is cast from here.

export function SpellInfoButton({ name, onOpen, className }: { name: string; onOpen: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      aria-label={`Read ${name}`}
      className={cn(
        "flex size-9 items-center justify-center rounded-full border border-amber-500/60 bg-stone-950/90 text-amber-200",
        className,
      )}
    >
      <Info className="size-5" />
    </button>
  );
}

const LEVELS = ["Cantrip", "1st level", "2nd level", "3rd level"];

export function HandSpellInfo({ card, fact, onClose }: { card: HandCard | null; fact: SpellFact | undefined; onClose: () => void }) {
  const rows: Array<[string, string | undefined]> = fact
    ? [
        ["Casting time", fact.castingTime],
        ["Range", fact.range],
        ["Duration", fact.duration ? `${fact.duration}${fact.concentration && !/concentration/i.test(fact.duration) ? " (concentration)" : ""}` : fact.concentration ? "Concentration" : ""],
        ["Components", fact.components],
      ]
    : [];
  return (
    <Sheet
      open={card !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={card?.name ?? "Spell"}
    >
      {fact ? (
        <div className="space-y-3 text-sm text-stone-200">
          <p className="text-xs text-stone-400">
            {LEVELS[fact.level] ?? `${fact.level}th level`}
            {fact.school ? ` · ${fact.school}` : ""}
            {card?.resource ? ` · ${card.resource}` : ""}
          </p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {rows.map(([label, value]) =>
              value ? (
                <div key={label} className="contents">
                  <dt className="text-stone-500">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ) : null,
            )}
          </dl>
          <p className="whitespace-pre-wrap leading-relaxed">{fact.desc || card?.rules}</p>
          {fact.higherLevel ? (
            <p className="whitespace-pre-wrap leading-relaxed">
              <span className="font-semibold text-amber-100">At higher levels. </span>
              {fact.higherLevel}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-stone-300">{card?.rules || "This server has no text for that spell."}</p>
      )}
    </Sheet>
  );
}
