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

test("anchor an existing pasted chord via prominent buttons, cancel, keyboard, and reload", async ({ page }) => {
  await page.setViewportSize({ width: 810, height: 1080 });
  await page.goto("/write/");
  const editor = page.getByRole("textbox", { name: "Song draft" });
  const text = "Verse 1\n|: Cmaj7   F#m7/B   E♭7 :|\nA little thread of light.";
  const source = text.indexOf("F#m7/B");
  const target = text.indexOf("thread");
  await editor.fill(text);
  await editor.evaluate((el: HTMLTextAreaElement, i) => { el.focus(); el.setSelectionRange(i + 1, i + 3); }, source);
  const action = page.getByRole("button", { name: /^Anchor chord/ });
  await expect(action).toBeVisible();
  await expect(action).toHaveText(/Enter/);
  await action.click();
  await expect(page.getByText("F#m7/B selected.", { exact: true })).toBeVisible();
  await expect(editor).toHaveValue(text);
  await page.getByRole("button", { name: /Cancel Esc/ }).click();
  await expect(editor).toHaveValue(text);
  await expect(action).toBeVisible();

  // The same documented shortcut selects and then commits, and Esc cancels.
  await editor.evaluate((el: HTMLTextAreaElement, i) => { el.focus(); el.setSelectionRange(i, i + 6); }, source);
  await editor.press("Meta+Shift+Enter");
  await expect(page.getByRole("button", { name: /^Anchor here:/ })).toBeVisible();
  await editor.press("Escape");
  await expect(action).toBeVisible();
  await expect(editor).toHaveValue(text);
  await editor.evaluate((el: HTMLTextAreaElement, i) => { el.focus(); el.setSelectionRange(i, i + 6); }, source);
  await editor.press("Control+Shift+Enter");
  await editor.evaluate((el: HTMLTextAreaElement, i) => { el.focus(); el.setSelectionRange(i, i+6); }, target);
  await editor.press("Control+Shift+Enter");
  const moved = text.replace("F#m7/B", " ".repeat(6)).replace("thread", "[F#m7/B]thread");
  await expect(editor).toHaveValue(moved);
  await page.reload();
  await expect(editor).toHaveValue(moved);
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByLabel("Anchored chord line").getByText("F#m7/B", { exact: true })).toBeVisible();

  // Pointer path also confirms, with another duplicate-free move.
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await editor.evaluate((el: HTMLTextAreaElement) => { const pos=el.value.indexOf("E♭7"); el.focus(); el.setSelectionRange(pos, pos + 3); });
  await action.click();
  await editor.evaluate((el: HTMLTextAreaElement) => { const pos=el.value.indexOf("light"); el.focus(); el.setSelectionRange(pos, pos + 5); });
  await page.getByRole("button", { name: /^Anchor here:/ }).click();
  const twice = moved.replace("E♭7"," ".repeat(3)).replace("light","[E♭7]light");
  await expect(editor).toHaveValue(twice);
});

test("touch-sized anchor button retains an iPad selection after blur", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 810, height: 1080 }, baseURL: "http://localhost:3001" });
  try {
    const page = await context.newPage();
    await page.goto("/write/");
    const editor = page.getByRole("textbox", { name: "Song draft" });
    const text = "Am7    D/F#    G\nA small original thought";
    await editor.fill(text);
    await editor.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(8, 10); });
    await page.getByRole("button", { name: /^Anchor chord/ }).tap();
    await expect(page.getByText("D/F# selected.", { exact: true })).toBeVisible();
    await editor.evaluate((el: HTMLTextAreaElement) => { const i=el.value.indexOf("original"); el.focus(); el.setSelectionRange(i, i+8); });
    await page.getByRole("button", { name: /^Anchor here:/ }).tap();
    await expect(editor).toHaveValue(text.replace("D/F#", " ".repeat(4)).replace("original", "[D/F#]original"));
  } finally { await context.close(); }
});
