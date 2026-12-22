// Build 45: the table as a new device finds it. The hand is put away until
// its arrow is tapped, stays the way its player left it over a reload, and
// the Lead, Notes and Context tabs and the microphone are not there.
import { check, eventually, sleep } from "../lib.mjs";

export default {
  name: "tidy-phone",
  viewports: ["phone"],
  async run(t) {
    const { page, root, ids } = t;
    await t.open(`/campaigns/${ids.campaignId}`);
    await eventually(() => page.locator(`${root}.cine-stage`).count(), { label: "the table's stage" });
    const bar = page.locator(`${root}nav.cine-bottombar`).locator("visible=true").first();
    await t.tap(bar.getByRole("button", { name: /^table$/i }));
    await sleep(600);
    for (const tab of ["lead", "notes", "context"]) {
      check((await page.locator(`${root}[data-tour="tab-${tab}"]`).locator("visible=true").count()) === 0, `no ${tab} tab until it is switched on`);
    }
    const desk = page.locator(`${root}form.session-desk`).locator("visible=true").first();
    check((await desk.getByRole("button", { name: /dictat|microphone|hold to talk/i }).count()) === 0, "no microphone by the message box");
    const hand = page.locator(`${root}section.hand`).locator("visible=true").first();
    const show = hand.getByRole("button", { name: "Show your hand" });
    await eventually(() => show.count(), { label: "the arrow that opens the hand" });
    check((await hand.locator(".hand-card").count()) === 0, "the hand starts put away");
    const arrow = await show.boundingBox();
    check(arrow.width >= 40 && arrow.height >= 40, `the arrow is big enough for a thumb (${arrow.width} by ${arrow.height})`);
    await t.shot("put-away");
    await t.tap(show);
    await eventually(() => hand.locator(".hand-card").count(), { label: "the cards" });
    await t.shot("opened");
    await t.open(`/campaigns/${ids.campaignId}`);
    await t.tap(bar.getByRole("button", { name: /^table$/i }));
    await eventually(() => hand.locator(".hand-card").count(), { label: "an opened hand still open after a reload" });
  },
};
