import { expect, test } from "@playwright/test";

test("mark a chart section with one tap in Perform and retrieve it from the saved take", async ({ page }) => {
  await page.addInitScript(() => {
    // Deterministic audio source on Mac and CI WebKit without opening a device.
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [] }) },
    });
    class TestRecorder {
      static isTypeSupported() { return true; }
      mimeType = "audio/mp4";
      audioBitsPerSecond = 160000;
      state = "inactive";
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = "recording"; }
    pause() { this.state = "paused"; }
    resume() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["fake audio"], { type: this.mimeType }) });
        this.onstop?.();
      }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: TestRecorder });
  });
  await page.goto("/");
  const launcher = page.getByRole("button", { name: "Rehearsal recorder" });
  const feedback = page.getByRole("button", { name: "Send feedback" });
  await expect(launcher).toBeVisible();
  await expect(feedback).toBeVisible();
  await page.getByRole("button",{name:"Open Sets",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Sets",exact:true})).toBeVisible();
  await page.getByPlaceholder(/New set/).fill("Fixture Set");
  await page.getByRole("button",{name:"Create",exact:true}).click();
  await expect(page.getByText("Fixture Set",{exact:true}).first()).toBeVisible();
  await page.getByLabel("Close",{exact:true}).click();
  const editButton = (await launcher.boundingBox())!;
  const feedbackButton = (await feedback.boundingBox())!;
  expect(editButton.y + editButton.height).toBeLessThanOrEqual(feedbackButton.y);
  expect(page.viewportSize()!.width - editButton.x - editButton.width).toBeLessThan(24);
  await page.evaluate(() => {
    const score = {
      id: "rehearsal-marker-demo", title: "Rehearsal marker test", composer: "", measures: 4,
      staves: [], sections: [{ id: "verse-id", label: "Verse 1", lines: [{ chords: "Am", lyrics: "Play this part" }] }],
    };
    const prior = JSON.parse(localStorage.getItem("notation-app-store") ?? '{"state":{},"version":9}');
    prior.state.score = score;
    prior.state.history = [score];
    prior.state.historyIndex = 0;
    prior.state.uiState = { ...prior.state.uiState, performMode: true, currentSongId: "take-chart" };
    localStorage.setItem("notation-app-store", JSON.stringify(prior));
  });
  await page.reload();
  const perform = page.locator(".fixed.inset-0.z-50").filter({ has: page.getByRole("button", { name: "Edit (exit perform mode)" }) });
  const marker = perform.getByRole("button", { name: "Mark this spot" });
  await expect(perform.getByText("Play this part", { exact: true })).toBeVisible();
  await perform.getByRole("button",{name:"Open Sets",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Sets",exact:true})).toBeVisible();
  await expect(page.getByText("Fixture Set",{exact:true}).first()).toBeVisible();
  await page.getByLabel("Close",{exact:true}).click();
  await expect(marker).toHaveCount(0);
  await expect(launcher).toHaveAttribute("aria-expanded", "false");
  await launcher.click();
  await expect(launcher).toHaveAttribute("aria-expanded", "true");
  const panel = page.getByRole("region", { name: "Rehearsal recorder" });
  const launcherBox = (await launcher.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(viewport.width - launcherBox.x - launcherBox.width).toBeLessThan(24);
  expect(viewport.height - launcherBox.y - launcherBox.height).toBeLessThan(80);
  expect(launcherBox.height).toBeGreaterThanOrEqual(44);
  expect(panelBox.x).toBeGreaterThanOrEqual(0);
  expect(panelBox.y).toBeGreaterThanOrEqual(0);
  expect(panelBox.x + panelBox.width).toBeCloseTo(launcherBox.x + launcherBox.width);
  expect(panelBox.y + panelBox.height).toBeLessThan(launcherBox.y);
  const pager = (await perform.getByRole("button", { name: "Next page" }).boundingBox())!;
  expect(launcherBox.y + launcherBox.height <= pager.y || launcherBox.x >= pager.x + pager.width).toBe(true);

  await page.getByRole("checkbox", { name: /Record chart activity/ }).uncheck();
  const wakeLock = page.getByRole("checkbox", { name: /Keep screen awake/ });
  await wakeLock.uncheck();
  const start=page.getByRole("button", { name: /Start rehearsal/ });
  await expect(start).toBeDisabled();
  await page.getByRole("checkbox",{name:/Everyone agrees to record/}).check();
  await expect(start).toBeEnabled();
  page.once("dialog",async dialog=>{await dialog.dismiss();throw new Error("Start should not open a browser confirmation");});
  await start.click();
  await expect(marker).toBeVisible();
  const dock=perform.getByRole("region",{name:"Rehearsal quick controls"});
  const chart=perform.getByTestId("perform-chart-viewport");
  const chartRect=(await chart.boundingBox())!;
  const dockRect=(await dock.boundingBox())!;
  expect(chartRect.y+chartRect.height).toBeLessThanOrEqual(dockRect.y+1);
  expect(dockRect.height).toBeLessThan(65);
  // The same ongoing take at phone width has its own two-row dock.
  await page.setViewportSize({width:390,height:844});
  const mobileChart=(await chart.boundingBox())!;
  const mobileDock=(await dock.boundingBox())!;
  expect(mobileChart.y+mobileChart.height).toBeLessThanOrEqual(mobileDock.y+1);
  expect(mobileDock.x+mobileDock.width).toBeLessThanOrEqual(390);
  const mobileClock=(await launcher.boundingBox())!;
  expect(mobileDock.y+mobileDock.height).toBeLessThanOrEqual(mobileClock.y+1);
  await expect(marker).toBeEnabled();
  await page.setViewportSize(viewport);
  await perform.getByRole("button",{name:"Display",exact:true}).click();
  await perform.getByRole("button",{name:"Toggle columns"}).click();
  await perform.getByRole("button",{name:"Display",exact:true}).click();
  await expect(perform.locator('[data-rehearsal-perform-scroll="horizontal"]')).toBeVisible();
  const paginatedRect=(await chart.boundingBox())!;
  expect(paginatedRect.y+paginatedRect.height).toBeLessThanOrEqual((await dock.boundingBox())!.y+1);
  await perform.getByRole("button",{name:"Display",exact:true}).click();
  await perform.getByRole("button",{name:"Toggle columns"}).click();
  await perform.getByRole("button",{name:"Display",exact:true}).click();
  await expect(perform.locator('[data-rehearsal-perform-scroll="vertical"]')).toBeVisible();
  // Mode switching must never stop or restart the current recording.
  await perform.getByRole("button",{name:"Edit (exit perform mode)"}).click();
  await expect(dock).toHaveCount(0);
  await expect(launcher).toContainText("Rehearsal clock");
  await page.getByRole("button",{name:"Perform",exact:true}).click();
  await expect(marker).toBeEnabled();
  const stopControl = (await perform.getByRole("button", { name: "Stop & save" }).boundingBox())!;
  expect(stopControl.y + stopControl.height).toBeLessThanOrEqual(launcherBox.y);
  await expect(launcher).toHaveAttribute("aria-expanded", "false");
  await perform.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(marker).toBeDisabled();
  const stopWhilePaused=perform.getByRole("button",{name:"Stop & save",exact:true});
  await expect(stopWhilePaused).toBeEnabled();
  const resume=perform.getByRole("button",{name:"Resume",exact:true});
  await expect(resume).toBeVisible();
  await page.waitForTimeout(1300); // Intentionally create a gap to check audio time versus wall time.
  await resume.click();
  await expect(marker).toBeEnabled();
  await marker.click();
  await expect(perform.getByRole("status").filter({ hasText: "Spot marked" })).toBeVisible();
  await expect(perform.getByText("Play this part", { exact: true })).toBeVisible();
  const outside=perform.getByRole("button",{name:"Using outside chart",exact:true});
  const back=perform.getByRole("button",{name:"Back in Charts",exact:true});
  await outside.click();
  await expect(back).toHaveAttribute("aria-pressed","true");
  await marker.click();
  await expect(perform.getByRole("status").filter({ hasText: "Spot marked" })).toBeVisible();
  await back.click();
  await expect(outside).toHaveAttribute("aria-pressed","false");
  await perform.getByRole("button", { name: "Stop & save" }).click();
  await expect(page.getByRole("button", { name: "Export activity log" })).toBeVisible();
  await expect(perform.getByRole("button",{name:"Start another take",exact:true})).toBeVisible();
  await expect(marker).toHaveCount(0);
  const continueTake=panel.getByRole("button",{name:"Start another take in this rehearsal"});
  await expect(continueTake).toBeDisabled();
  const events = await page.evaluate(() => new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    const db = indexedDB.open("charts-rehearsal-v1");
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const rows = db.result.transaction("events").objectStore("events").getAll();
      rows.onsuccess = () => { db.result.close(); resolve(rows.result); };
      rows.onerror = () => reject(rows.error);
    };
  }));
  expect(events.map(event => event.kind)).toEqual(["marker","outside-chart","marker","back-in-charts","stop"]);
  expect(events[2]).not.toHaveProperty("chartId");
  expect(events[2]).not.toHaveProperty("sectionId");
  expect(Number(events[1].elapsedMs)).toBeLessThan(Number(events[3].elapsedMs));
  const newest=events.at(-1)!;
  expect(Number(newest.wallTime)-Number(events[0].wallTime)).toBeLessThan(3000);
  const timing=await page.evaluate(()=>new Promise<number>((resolve,reject)=>{
    const db=indexedDB.open("charts-rehearsal-v1");db.onerror=()=>reject(db.error);
    db.onsuccess=()=>{const q=db.result.transaction("sessions").objectStore("sessions").getAll();
      q.onsuccess=()=>{db.result.close();resolve(q.result[0].startedAt);};q.onerror=()=>reject(q.error);};
  }));
  expect(Number(newest.wallTime)-timing-Number(newest.elapsedMs)).toBeGreaterThanOrEqual(1100);
  expect(events[0]).toMatchObject({
    chartId: "take-chart", title: "Rehearsal marker test", sectionId: "verse-id", sectionLabel: "Verse 1",
    elapsedMs: expect.any(Number),
  });
  await panel.getByRole("checkbox",{name:/Everyone agrees to record/}).check();
  await continueTake.click();
  await perform.getByRole("button",{name:"Stop & save",exact:true}).click();
  await expect(panel.getByText(/ · 2 takes/)).toBeVisible();
  await expect(panel.getByRole("button",{name:"Rehearsal report",exact:true})).toHaveCount(1);
  await panel.getByRole("button",{name:"Rehearsal report",exact:true}).click();
  const nav=page.getByRole("navigation",{name:"Full rehearsal takes"});
  await expect(nav.getByRole("button",{name:"Full Take 1"})).toHaveAttribute("aria-current","true");
  await expect(page.getByRole("region",{name:"Outside Charts",exact:true})).toBeVisible();
  await nav.getByRole("button",{name:"Full Take 2"}).click();
  await expect(nav.getByRole("button",{name:"Full Take 2"})).toHaveAttribute("aria-current","true");
});
