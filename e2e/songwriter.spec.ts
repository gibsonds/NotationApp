import { test, expect } from "@playwright/test";

test("immediate draft, normal Enter, reload, independent drafts and preview", async ({ page }) => {
  await page.goto("/write/");
  const editor = page.getByRole("textbox", { name: "Song draft" });
  await expect(editor).toBeFocused();
  await editor.pressSequentially("C    G/B");
  await editor.press("Enter");
  await editor.pressSequentially("  A little room");
  await editor.press("Enter");
  await editor.press("Enter");
  const content = "C    G/B\n  A little room\n\n";
  await expect(editor).toHaveValue(content);
  await page.reload();
  await expect(editor).toHaveValue(content);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByLabel("Chord-aware preview").getByText("C    G/B")).toHaveClass(/text-amber-300/);
  await page.getByRole("button", { name: "New", exact: false }).click();
  await expect(editor).toHaveValue("");
  await expect(editor).toBeFocused();
  await editor.fill("Another draft");
  await page.getByRole("button", { name: "Drafts" }).click();
  await page.getByRole("button", { name: /A little room/ }).click();
  await expect(editor).toHaveValue(content);
});

test("Charts handoff does not open automatically; new chart retains source draft", async ({ page }) => {
  await page.goto("/write/");
  const editor = page.getByRole("textbox", { name: "Song draft" });
  await editor.fill("C   G\nA little room");
  await page.getByText("More · export and open in Charts").click();
  await page.getByRole("button", { name: "Open in Charts…" }).click();
  await expect(page.getByRole("region", { name: "Songwriter import" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open as new chart" })).toBeVisible();
  await page.getByRole("button", { name: "Open as new chart" }).click();
  await expect(page.getByRole("region", { name: "Songwriter import" })).toHaveCount(0);
  await page.goto("/write/");
  await expect(editor).toHaveValue("C   G\nA little room");
});

test("phone layout controls persist and selected lyric anchors can detach", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/write/");
  const editor = page.getByRole("textbox", { name: "Song draft" });
  await editor.fill("Verse 1\nA small thought\nChorus\nC F G C");
  await page.getByRole("button", { name: "Aa", exact: true }).click();
  const font = page.getByRole("slider", { name: "Font size" });
  await font.focus();
  await font.press("End");
  await expect(editor).toHaveCSS("font-size", "36px");
  const margin = page.getByRole("slider", { name: "Side margins" });
  await margin.focus();
  await margin.press("Home");
  await page.reload();
  await expect(editor).toHaveCSS("font-size", "36px");
  await page.getByRole("button", { name: "Aa", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Side margins" })).toHaveValue("4");
  await page.getByRole("button", { name: "Aa", exact: true }).click();

  await editor.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(17, 24);
  });
  await page.getByRole("button", { name: "+ Chord" }).click();
  await page.getByRole("textbox", { name: "Chord symbol" }).fill("G/B");
  await page.getByRole("button", { name: "Anchor", exact: true }).click();
  await expect(editor).toHaveValue("Verse 1\nA small t[G/B]hought\nChorus\nC F G C");
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByLabel("Anchored chord line").getByText("G/B", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Song analysis", { exact: true }).getByText("VC")).toBeVisible();
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await editor.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(18, 18); });
  await page.getByRole("button", { name: "+ Chord" }).click();
  await page.getByRole("button", { name: "Detach line" }).click();
  await expect(editor).toHaveValue("Verse 1\n         G/B\nA small thought\nChorus\nC F G C");
});
