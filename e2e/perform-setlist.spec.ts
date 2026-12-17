import { expect, test } from "@playwright/test";

test("perform the pasted setlist, link a missing chart and jump between songs", async ({ page }) => {
  const score = (id: string, title: string, ...lyrics: string[]) => ({
    id, title, composer: "", tempo: 120, timeSignature: "4/4", keySignature: "C", measures: 4, staves: [],
    sections: [{ id: "v", label: "Verse 1", lines: lyrics.map(text => ({ chords: "", lyrics: text })) }],
  });
  const list = score("list", "Rehearsal Setlist", "SET 1 - ALL ELECTRIC", "1. Song One", "2. No Chart", "3. Second Song", "", "SET 2", "1. Final Song - acoustic");
  const charts = [score("a", "Song One", "First chart"), score("b", "Second Song", "Second chart"),
    score("c", "Final Song", "Last chart"), score("d", "Unlisted arrangement", "Extra chart")].map(score => ({ id: score.id, title: score.title, score, savedAt: 1 }));
  await page.goto("/");
  await page.evaluate(({ list, charts }) => {
    localStorage.setItem("notation-app-songs", JSON.stringify([...charts,{id:list.id,title:list.title,score:list,savedAt:2}]));
    const prior = JSON.parse(localStorage.getItem("notation-app-store") ?? '{"state":{},"version":9}');
    prior.state.score = list;
    prior.state.history = [list];
    prior.state.historyIndex = 0;
    prior.state.uiState = { ...prior.state.uiState, performMode: false };
    localStorage.setItem("notation-app-store", JSON.stringify(prior));
  }, { list, charts });
  await page.reload();
  const stored=await page.evaluate(()=>localStorage.getItem("notation-app-songs"));
  await page.getByRole("button",{name:"Open Sets",exact:true}).click();
  const reference=page.getByRole("region",{name:"Setlist charts"});
  await expect(reference.getByText("Rehearsal Setlist",{exact:true})).toBeVisible();
  await reference.getByRole("button",{name:"Edit chart"}).click();
  await expect(reference).toHaveCount(0);
  await page.getByRole("button",{name:"Open Sets",exact:true}).click();
  await reference.getByRole("button",{name:"Open in Perform"}).click();
  expect(await page.evaluate(()=>localStorage.getItem("notation-app-songs"))).toBe(stored);
  const perform = page.locator(".fixed.inset-0.z-50").filter({ has: page.getByRole("button", { name: "Edit (exit perform mode)" }) });
  await expect(perform.getByRole("heading", { name: "Set 1 ALL ELECTRIC" })).toBeVisible();
  await expect(perform.getByRole("heading", { name: "Verse 1" })).toHaveCount(0);
  await perform.getByRole("button", { name: /Song One/ }).click();
  await expect(perform.getByText("First chart", { exact: true })).toBeVisible();
  await perform.getByRole("button", { name: /Next song.*skip 1/ }).click();
  await expect(perform.getByText("Second chart", { exact: true })).toBeVisible();
  await perform.getByRole("button", { name: /Jump to song/ }).click();
  await perform.getByRole("button", { name: /Final Song.*acoustic/ }).click();
  await expect(perform.getByText("Last chart", { exact: true })).toBeVisible();
  await expect(perform.getByText("End of setlist")).toBeVisible();
  await perform.getByRole("button", { name: /Setlist/ }).click();
  await perform.getByRole("button", { name: "Link chart for No Chart" }).click();
  await perform.getByRole("combobox", { name: "Chart for No Chart" }).selectOption("d");
  await perform.getByRole("button", { name: /No Chart/ }).click();
  await expect(perform.getByText("Extra chart", { exact: true })).toBeVisible();
});
