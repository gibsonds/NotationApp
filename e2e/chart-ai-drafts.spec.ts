import { expect, test } from "@playwright/test";

test.skip(!process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID || !process.env.NEXT_PUBLIC_API_BASE, "Run with authenticated Charts environment variables");

test("exports one section, reviews without saving, rejects a stale draft, then applies a fresh reviewed draft", async ({ page }) => {
  const chart = {
    id: "demo-chart-ai", title: "Draft test chart", composer: "", tempo: 120,
    timeSignature: "4/4", keySignature: "C", measures: 4, anacrusis: false,
    staves: [], chordSymbols: [], rehearsalMarks: [], repeats: [], measureChanges: [],
    sections: [
      { id: "verse", label: "Verse 1", lines: [{ chords: "Am", lyrics: "Shared lyric" }] },
      { id: "chorus", label: "Chorus", lines: [{ chords: "D", lyrics: "Not for the AI" }] },
    ], form: [], metadata: {}, annotations: [],
  };
  let dto = { id: "song-a", title: chart.title, score: chart, savedAt: 1, updatedAt: 1, version: "v1" };
  await page.addInitScript((initialChart) => {
    if (localStorage.getItem("ai-exchange-seeded")) return;
    localStorage.setItem("ai-exchange-seeded", "1");
    const auth = { access_token: "test-token", expires_at: Date.now() + 3600000, claims: { sub: "test-user" } };
    localStorage.setItem("notation-app-auth", JSON.stringify(auth));
    localStorage.setItem("notation-app-active-songbook", "book-a");
    localStorage.setItem("notation-app-store:test-user:book-a", JSON.stringify({ version: 14, state: {
      score: initialChart, history: [initialChart], historyIndex: 0, stepEntryHistory: [null], uiState: { currentSongId: "song-a" },
    } }));
    localStorage.setItem("notation-app-songs:test-user:book-a", JSON.stringify([{ id: "song-a", title: initialChart.title, score: initialChart, savedAt: 1, cloudVersion: "v1" }]));
  }, chart);
  let role = "editor";
  const atomicWrites: unknown[] = [];
  await page.route("**/*", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path.endsWith("/me")) return route.fulfill({ json: { sub: "test-user", memberships: [{ songbookId: "book-a", name: "Personal", role }] } });
    if (path.endsWith("/oauth/session")) return route.fulfill({ json: { ok: true } });
    if (path.endsWith("/songbooks/book-a/songs/song-a") || path.endsWith("/songbooks/book-a/songs/song-a!apply-ai-draft-v1")) {
      if (req.method() === "GET") return route.fulfill({ json: dto });
      const body = req.postDataJSON();
      if (!path.endsWith("!apply-ai-draft-v1")) return route.fulfill({ json: dto });
      atomicWrites.push(body);
      if (role !== "editor") return route.fulfill({ status: 403, json: { error: "forbidden" } });
      if (body.expectedVersion !== dto.version) return route.fulfill({ status: 409, json: { error: "conflict", current: dto } });
      dto = { ...dto, score: body.score, version: "v3", savedAt: Date.now() };
      return route.fulfill({ json: dto });
    }
    if (path.endsWith("/songbooks/book-a/songs")) return route.fulfill({ json: { songs: [dto] } });
    return route.continue();
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: chart.title })).toBeVisible();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.getByText("AI Drafts…", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "AI Drafts" });
  const prepare = async () => {
    await dialog.getByLabel("Chart section").selectOption("verse");
    await dialog.getByLabel("What should the AI work on?").fill("Replace the first chord with Cmaj7");
    await dialog.getByRole("button", { name: "Prepare task" }).click();
    await expect(dialog.getByLabel("Task to share")).toHaveValue(/Shared lyric/);
    const task = await dialog.getByLabel("Task to share").inputValue();
    expect(task).not.toMatch(/Not for the AI|Draft test chart|test-user|book-a|song-a/);
    const request = /"request":"([^"]+)"/.exec(task)?.[1];
    expect(request).toBeTruthy();
    await dialog.getByLabel("Paste AI reply").fill(JSON.stringify({ format: "charts-draft-v1", request, changes: [{ line: 1, chords: "Cmaj7" }] }));
    await dialog.getByRole("button", { name: "Review changes" }).click();
    await expect(dialog.getByText("Cmaj7", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Am", { exact: true })).toBeVisible();
  };

  await prepare();
  expect(dto.score.sections[0].lines[0].chords).toBe("Am");
  expect(atomicWrites).toHaveLength(0);
  dto = { ...dto, version: "v2" };
  await dialog.getByRole("button", { name: "Apply and save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("saved chart changed");
  expect(atomicWrites).toHaveLength(0);

  await dialog.getByRole("button", { name: "Start over" }).click();
  await prepare();
  role = "viewer";
  await dialog.getByRole("button", { name: "Apply and save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("need editing access");
  expect(atomicWrites).toHaveLength(0);

  role = "editor";
  await dialog.getByRole("button", { name: "Review changes" }).click();
  await dialog.getByRole("button", { name: "Apply and save" }).click();
  await expect(dialog.getByRole("status")).toContainText("Draft applied and saved");
  expect(atomicWrites).toHaveLength(1);
  expect(atomicWrites[0]).toMatchObject({ expectedVersion: "v2", expectedSubject: "test-user" });
  expect(dto.score.sections[0].lines[0].chords).toBe("Cmaj7");
  expect(dto.score.sections[1]).toEqual(chart.sections[1]);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("Cmaj7", { exact: true })).toBeVisible();
});
