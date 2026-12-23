// Build 47: the Adjust screen changes a hero's expertise and tools once the
// campaign has started, with Save in reach at the top however far down the
// dialog is scrolled.
import { check, eventually, sleep } from "../lib.mjs";

export default {
  name: "adjust-training",
  viewports: ["phone"],
  async run(t) {
    const { page, root, ids, base, api } = t;
    const url = `${base}/api/campaigns/${ids.longId}`;
    const hero = async () => (await (await api.get(`${url}/sheet`)).json()).sheet;
    const start = await hero();
    const training = { ...start.proficiencies, skills: ["persuasion", "investigation", "stealth"], expertise: ["persuasion", "investigation"], tools: ["thieves' tools"] };
    const set = await api.patch(`${url}/sheets/${start.id}`, { data: { proficiencies: training, reason: "browser check" } });
    check(set.ok(), `the rogue's training is set (${set.status()})`);
    await t.open(`/campaigns/${ids.longId}`);
    const card = page.locator(`${root}button[title="View full character sheet"]`).filter({ hasText: start.name }).locator("visible=true").first();
    for (const selector of [`${root}[data-tour="tab-party"]`, `${root}.cine-party button`]) {
      if (await card.count()) break;
      const door = page.locator(selector).locator("visible=true").first();
      if (await door.count()) {
        await t.tap(door);
        await sleep(800);
      }
    }
    await eventually(() => card.count(), { timeoutMs: 20_000, label: "the rogue's party card" });
    await t.tap(card);
    const adjust = page.getByRole("button", { name: /^Adjust$/ }).locator("visible=true").first();
    await eventually(() => adjust.count(), { timeoutMs: 20_000, label: "the Adjust button" });
    await t.tap(adjust);
    const section = page.locator('[data-section="training"]');
    await eventually(() => section.count(), { label: "the Training section" });
    await section.scrollIntoViewIfNeeded();
    const pick = (name) => section.getByRole("button", { name, exact: true });
    check(await pick("Thieves' tools").isDisabled(), "a third pick waits for one to be let go");
    await t.tap(pick("Investigation"));
    await t.tap(pick("Thieves' tools"));
    await section.getByLabel("Add a tool proficiency").selectOption("disguise kit");
    await sleep(400);
    await t.shot("training");
    await page.getByLabel(/Reason/).scrollIntoViewIfNeeded();
    const save = page.getByRole("button", { name: "Save", exact: true }).locator("visible=true").first();
    const box = await save.boundingBox();
    check(box && box.y >= 0 && box.y < 260, `Save stays at the top when scrolled down (${JSON.stringify(box)})`);
    await t.shot("scrolled");
    await t.tap(save);
    await eventually(async () => (await hero()).proficiencies.expertise.includes("thieves' tools"), { label: "the change is saved" });
    const after = (await hero()).proficiencies;
    check(JSON.stringify(after.expertise) === JSON.stringify(["persuasion", "thieves' tools"]), `expertise is swapped (${after.expertise})`);
    check(after.tools.includes("disguise kit"), `the new tool is there (${after.tools})`);
  },
};
