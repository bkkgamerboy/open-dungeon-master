// Build 46: a character's PDF and Export leave the app. In the phone app the
// file is a blob: the page reads back before the share sheet opens; its own
// content policy refused that, and every export ended in "Failed to fetch".
// In the app (--app) the test waits for the share sheet to be asked for; in a
// browser, for the download. The sheet's labels must also stay in their tiles.
import { check, eventually, sleep } from "../lib.mjs";

export default {
  name: "sheet-export",
  viewports: ["phone"],
  async run(t) {
    const { page, root, ids, app } = t;
    await t.open(`/campaigns/${ids.quietId}`);
    // A desktop Chromium has no share sheet, so one is put there to be asked.
    await page.evaluate(() => {
      window.__shared = 0;
      const share = async () => {
        window.__shared += 1;
      };
      Object.defineProperty(navigator, "share", { configurable: true, value: share });
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    });
    const card = page.locator(`${root}button[title="View full character sheet"]`).filter({ hasText: "Sister Ama" }).locator("visible=true").first();
    for (const selector of [`${root}[data-tour="tab-party"]`, `${root}.cine-party button`]) {
      if (await card.count()) break;
      const door = page.locator(selector).locator("visible=true").first();
      if (await door.count()) {
        await t.tap(door);
        await sleep(800);
      }
    }
    await eventually(() => card.count(), { timeoutMs: 20_000, label: "Sister Ama's party card" });
    await t.tap(card);
    const button = page.getByRole("button", { name: /Download PDF/ }).locator("visible=true").first();
    await eventually(() => button.count(), { timeoutMs: 20_000, label: "the Download PDF button" });
    await sleep(1_500);
    const spilled = await page.locator(".sheet-vital .sheet-vital-label").evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth + 1).map((label) => label.textContent),
    );
    check(!spilled.length, `every label is inside its tile (${spilled.join(", ")})`);
    await t.shot("sheet");
    const download = app ? null : page.waitForEvent("download", { timeout: 30_000 });
    await t.tap(button);
    if (download) {
      check(/\.pdf$/.test((await download).suggestedFilename()), "the PDF is downloaded");
      return;
    }
    const toast = page.locator(".shell-toast");
    await eventually(async () => (await page.evaluate(() => window.__shared)) > 0 || (await toast.count()), { timeoutMs: 30_000, label: "the share sheet" });
    check((await page.evaluate(() => window.__shared)) > 0, `the share sheet is asked for the PDF (the app said: ${(await toast.allTextContents()).join(" ")})`);
  },
};
