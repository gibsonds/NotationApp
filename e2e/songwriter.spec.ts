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
