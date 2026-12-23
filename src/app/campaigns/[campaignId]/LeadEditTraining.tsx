"use client";

import { PickPill } from "@/app/characters/builder/steps/shared";
import { SectionHead } from "@/components/ui/SectionHead";
import { SRD_SKILLS } from "@/lib/srd";
import { cn } from "@/lib/cn";
import { ui } from "@/lib/ui";
import type { Proficiencies } from "@/lib/schemas/sheet";
import { ChipList } from "./LeadEditParts";
import { expertiseChoices, toolsToAdd, withoutTool } from "./lead-edit-training";

const nameOf = (id: string) =>
  SRD_SKILLS.find((skill) => skill.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);

// Expertise and tool proficiencies in the lead's Adjust dialog (build 47).
// Nothing else could change either once a campaign had started.
export function TrainingSection({
  value,
  classes,
  original,
  onChange,
}: {
  value: Proficiencies;
  classes: Array<{ id: string; level: number }>;
  original: string[];
  onChange: (next: Proficiencies) => void;
}) {
  const { options, slots, picked } = expertiseChoices(value, classes, original);
  const full = picked.length >= slots;
  return (
    <div className="mt-3 space-y-2 text-xs" data-section="training">
      <SectionHead title="Training" glyph="rest-proficiency" level="h3" />
      {slots > 0 ? (
        <div className="space-y-1.5">
          <p className="text-stone-400">
            Expertise: {picked.length} of {slots} picked.{" "}
            {full ? "Tap one to let it go, then pick another." : "Pick from the ones below."}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {options.map((id) => {
              const selected = picked.includes(id);
              return (
                <PickPill
                  key={id}
                  selected={selected}
                  disabled={!selected && full}
                  onClick={() =>
                    onChange({
                      ...value,
                      expertise: selected ? picked.filter((entry) => entry !== id) : [...picked, id],
                    })
                  }
                >
                  {nameOf(id)}
                </PickPill>
              );
            })}
          </div>
        </div>
      ) : null}
      <div className="space-y-1.5">
        <span className="text-stone-400">Tools</span>
        <ChipList values={value.tools} onRemove={(tool) => onChange(withoutTool(value, tool))} />
        <select
          aria-label="Add a tool proficiency"
          value=""
          disabled={value.tools.length >= 12}
          onChange={(event) => {
            if (event.target.value) {
              onChange({ ...value, tools: [...value.tools, event.target.value] });
            }
          }}
          className={cn(ui.input, "px-2.5 py-1.5")}
        >
          <option value="">Add a tool...</option>
          {toolsToAdd(value.tools).map((tool) => (
            <option key={tool} value={tool}>
              {nameOf(tool)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
