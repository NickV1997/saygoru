import { expect, test } from "@playwright/test";
import { signup } from "./helpers";

for (const surface of [
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "tablet", width: 820, height: 1180, touch: true },
  { name: "desktop", width: 1280, height: 800, touch: false },
]) {
  test.describe(surface.name, () => {
    test.use({
      viewport: { width: surface.width, height: surface.height },
      hasTouch: surface.touch,
      isMobile: surface.touch,
    });

    test("composer caret follows the visible text while editing and scrolling", async ({
      page,
    }, testInfo) => {
      // This test edits a draft without sending it or configuring a paid model.
      await page.route("**/rpc/me", async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { json: Record<string, unknown> };
        await route.fulfill({ response, json: { json: { ...body.json, needsModel: false } } });
      });
      await page.route("**/rpc/integrationSetup/get", (route) =>
        route.fulfill({
          json: { json: { canConfigure: false, needsSetup: false, providers: [] } },
        }),
      );
      await signup(
        page,
        `caret-${surface.name}-${Date.now()}@saygoru.test`,
        "password12",
        "Example",
      );
      const field = page.getByRole("combobox", { name: /Message/ });
      await expect(field).toBeEditable();
      const mirror = field.locator("..").locator(':scope > div[aria-hidden="true"]');
      const draft = "The quick brown fox jumps over the lazy dog.";
      await field.fill(draft);
      await expect(mirror).toHaveText(draft);

      const typography = (node: Element) => {
        const style = getComputedStyle(node);
        return Object.fromEntries(
          [
            "font-family",
            "font-size",
            "line-height",
            "font-weight",
            "letter-spacing",
            "padding-top",
            "padding-right",
            "padding-bottom",
            "padding-left",
            "white-space",
            "overflow-wrap",
            "word-break",
          ].map((name) => [name, style.getPropertyValue(name)]),
        );
      };
      expect(await mirror.evaluate(typography)).toEqual(await field.evaluate(typography));
      if (surface.touch)
        expect(
          Number.parseFloat(await field.evaluate((node) => getComputedStyle(node).fontSize)),
        ).toBeGreaterThanOrEqual(16);

      // Tap a glyph's visible left edge. The native textarea must put its caret
      // at that same character, even though its own text is transparent.
      const index = 17;
      const point = await mirror.evaluate((node, index) => {
        const range = document.createRange();
        range.setStart(node.firstChild!, index);
        range.setEnd(node.firstChild!, index + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 0.2, y: box.top + box.height / 2 };
      }, index);
      if (surface.touch) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      await expect(field).toHaveJSProperty("selectionStart", index);
      await field.pressSequentially("X");
      await expect(field).toHaveValue(`${draft.slice(0, index)}X${draft.slice(index)}`);
      const screenshot = testInfo.outputPath(`composer-caret-${surface.name}.png`);
      await page.screenshot({ path: screenshot, animations: "disabled", caret: "initial" });
      await testInfo.attach(`composer-caret-${surface.name}`, {
        path: screenshot,
        contentType: "image/png",
      });

      const longDraft = Array.from({ length: 12 }, (_, line) => `${line + 1}. ${draft}`).join("\n");
      await field.fill(longDraft);
      await field.press("Control+End");
      await expect.poll(() => field.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      await expect
        .poll(() => mirror.evaluate((node) => node.scrollTop))
        .toBe(await field.evaluate((node) => node.scrollTop));
    });
  });
}
