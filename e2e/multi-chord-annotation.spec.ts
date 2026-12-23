import { expect, test } from "@playwright/test";

const TEXT = "xx7799 xx7777 xx5557";
const LABELS = ["Chord diagram x x 7 7 9 9", "Chord diagram x x 7 7 7 7", "Chord diagram x x 5 5 5 7"];
const score = {
  id: "multi-chord-demo", title: "Multiple guitar chord diagrams",
  composer: "", tempo: 120, timeSignature: "4/4", keySignature: "C",
  measures: 16, staves: [],
  sections: [{
    id: "verse", label: "Verse",
    lines: Array.from({ length: 16 }, (_, i) => ({ chords: "| Em |", lyrics: `Line ${i + 1}` })),
  }],
  annotations: [{ id: "guitar-cue", kind: "chord", text: TEXT, anchorX: 0.5, anchorY: 0.25,
    color: "yellow", visibility: "personal", label: "Guitar", createdAt: 1 }],
};

for (const performMode of [false, true]) {
  test(`three chord shapes are visible together and persisted in ${performMode ? "Perform" : "Edit"}`, async ({ page }) => {
    await page.goto("/");
    await page.evaluate(({ score, performMode }) => {
      localStorage.setItem("notation-app-store", JSON.stringify({
        state: {
          score, history: [score], historyIndex: 0, stepEntryHistory: [null],
          uiState: {
            performMode, annotationMode: false, currentSongId: null,
            sidebarOpen: false, aiDrawerOpen: false, propsDrawerOpen: false,
            annotationFilters: { showShared: true, showPersonal: true, hiddenLabels: [], hideInPerformance: false },
          },
        }, version: 14,
      }));
    }, { score, performMode });
    await page.reload();
    const bubble = page.locator("[data-annotation-bubble]").last();
    const diagrams = bubble.locator('svg[role="img"]');
    await expect(diagrams).toHaveCount(3);
    await expect.poll(() => diagrams.evaluateAll(els => els.map(el => el.getAttribute("aria-label")))).toEqual(LABELS);
    await diagrams.first().scrollIntoViewIfNeeded();
    const rects = await diagrams.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
    expect(rects[1].left).toBeGreaterThan(rects[0].right);
    expect(rects[2].left).toBeGreaterThan(rects[1].right);
    await bubble.click();
    const dialog = page.getByRole("dialog", { name: "Edit annotation" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "Chord Diagram" })).toHaveValue(TEXT);
    const preview = dialog.locator('svg[role="img"]');
    await expect(preview).toHaveCount(3);
    await expect.poll(() => preview.evaluateAll(els => els.map(el => el.getAttribute("aria-label")))).toEqual(LABELS);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(diagrams).toHaveCount(3);
    await page.reload();
    await expect(page.locator("[data-annotation-bubble]").last().locator('svg[role="img"]')).toHaveCount(3);
  });
}
