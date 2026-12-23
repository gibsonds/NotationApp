import { expect, test } from "@playwright/test";

test("Edit annotations move with the chart content when scrolling", async ({ page }) => {
  const score = {
    id: "annotation-scroll-demo",
    title: "Annotation scroll demo",
    composer: "",
    tempo: 120,
    timeSignature: "4/4",
    keySignature: "C",
    measures: 32,
    staves: [],
    sections: Array.from({ length: 8 }, (_, index) => ({
      id: `section-${index}`,
      label: `Verse ${index + 1}`,
      lines: Array.from({ length: 6 }, (_, line) => ({
        chords: "| Em |",
        lyrics: `Section ${index + 1} line ${line + 1}`,
      })),
    })),
    annotations: [
      { id: "first", anchorX: 0.6, anchorY: 0.3, text: "First cue", color: "yellow", visibility: "shared", label: "", createdAt: 1 },
      { id: "second", anchorX: 0.7, anchorY: 0.75, text: "Second cue", color: "green", visibility: "shared", label: "", createdAt: 2 },
    ],
  };
  await page.goto("/");
  await page.evaluate((score) => {
    localStorage.setItem("notation-app-store", JSON.stringify({
      state: {
        score, history: [score], historyIndex: 0, stepEntryHistory: [null],
        uiState: {
          sidebarOpen: false, aiDrawerOpen: false, propsDrawerOpen: false,
          performMode: false, annotationMode: false, currentSongId: null,
          annotationFilters: { showShared: true, showPersonal: true, hiddenLabels: [], hideInPerformance: false },
        },
      },
      version: 14,
    }));
  }, score);
  await page.reload();
  await expect(page.locator("[data-bar-line]")).toHaveCount(48);
  await expect(page.locator("[data-annotation-bubble]")).toHaveCount(2);

  const measure = () => page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('[data-bar-line="section-3-2"]')!;
    const bubbles = [...document.querySelectorAll<HTMLElement>("[data-annotation-bubble]")];
    let scroller: HTMLElement | null = line;
    while (scroller && !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (!scroller) throw new Error("Expected the chart to have a scroll container");
    const layer = bubbles[0].parentElement!;
    return {
      scroll: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      viewportHeight: scroller.clientHeight,
      layerHeight: layer.getBoundingClientRect().height,
      lineTop: line.getBoundingClientRect().top,
      bubbleTops: bubbles.map(bubble => bubble.getBoundingClientRect().top),
    };
  });

  // Wait for fonts and first-layout changes before comparing geometry.
  await page.evaluate(async () => { await document.fonts.ready; });
  await expect.poll(async () => {
    const a = await measure();
    await new Promise(resolve => setTimeout(resolve, 150));
    const b = await measure();
    return Math.abs(a.layerHeight - b.layerHeight) + Math.abs(a.lineTop - b.lineTop);
  }).toBeLessThan(0.5);
  const before = await measure();
  expect(before.scrollHeight).toBeGreaterThan(before.viewportHeight * 2);
  expect(before.layerHeight).toBeGreaterThan(before.viewportHeight * 2);

  await page.locator('[data-bar-line="section-3-2"]').scrollIntoViewIfNeeded();
  await expect.poll(async () => (await measure()).scroll).toBeGreaterThan(250);
  const after = await measure();
  const shift = after.lineTop - before.lineTop;
  expect(shift).toBeLessThan(-250);
  for (let i = 0; i < before.bubbleTops.length; i++) {
    expect(Math.abs((after.bubbleTops[i] - before.bubbleTops[i]) - shift)).toBeLessThan(2);
  }

  await page.locator('[data-bar-line="section-6-2"]').scrollIntoViewIfNeeded();
  await expect.poll(async () => (await measure()).scroll).toBeGreaterThan(after.scroll + 250);
  const later = await measure();
  for (let i = 0; i < before.bubbleTops.length; i++) {
    expect(Math.abs((later.bubbleTops[i] - before.bubbleTops[i]) - (later.lineTop - before.lineTop))).toBeLessThan(2);
  }
});
