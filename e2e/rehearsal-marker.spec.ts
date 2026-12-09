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
  await expect(marker).toHaveCount(0);
  await page.getByRole("button", { name: "Rehearsal recorder" }).click();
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
  await perform.getByRole("button", { name: "Stop & save" }).click();
  await expect(page.getByRole("button", { name: "Export activity log" })).toBeVisible();
  await expect(perform.getByRole("button",{name:"New take",exact:true})).toBeVisible();
  await expect(marker).toHaveCount(0);
  await expect(start).toBeDisabled();
  const events = await page.evaluate(() => new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    const db = indexedDB.open("charts-rehearsal-v1");
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const rows = db.result.transaction("events").objectStore("events").getAll();
      rows.onsuccess = () => { db.result.close(); resolve(rows.result); };
      rows.onerror = () => reject(rows.error);
    };
  }));
  expect(events.map(event => event.kind)).toEqual(["marker", "stop"]);
  const newest=events[1];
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
});
