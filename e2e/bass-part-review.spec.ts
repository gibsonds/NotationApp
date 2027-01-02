import { expect, test } from "@playwright/test";

const score={id:"synthetic-score",title:"Synthetic practice chart",composer:"",tempo:120,timeSignature:"4/4",keySignature:"C",measures:4,staves:[],chordSymbols:[],rehearsalMarks:[],repeats:[],measureChanges:[],anacrusis:false,sections:[{id:"v1",label:"Verse 1",lines:[{chords:"| C | G",lyrics:""}]},{id:"c1",label:"Chorus",lines:[{chords:"| Am | F",lyrics:""}]},{id:"c2",label:"Chorus",lines:[{chords:"| Am | F",lyrics:""}]}],form:[],metadata:{},annotations:[]};
const pack={format:"charts-bass-reference-v1",title:"Synthetic local pack",references:[{id:"ref",title:score.title,aliases:[],key:"C",meter:"4/4",tempo:60,beatUnit:"quarter",sourceName:"synthetic.pdf",pageJpeg:"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAMAAwDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==",formComplete:true,sections:[{label:"V1",chordLabels:["C","G"]},{label:"C1",chordLabels:["Am","F"]},{label:"C2",cue:"Bass enters here only",cueType:"bass",chordLabels:["Ab"]}]}]};

test("link a private reference pack, review live discrepancy and retain it after reload without modifying the master", async ({page})=>{
  await page.goto("/");
  await page.evaluate(score=>{
    localStorage.setItem("notation-app-songs",JSON.stringify([{id:"song-1",title:score.title,score,savedAt:1}]));
    const prior=JSON.parse(localStorage.getItem("notation-app-store")??'{"state":{},"version":14}');
    prior.state.score=score; prior.state.history=[score]; prior.state.historyIndex=0;
    prior.state.uiState={...prior.state.uiState,currentSongId:"song-1",performMode:false};
    localStorage.setItem("notation-app-store",JSON.stringify(prior));
  },score);
  await page.reload();
  await expect(page.getByRole("heading",{name:score.title})).toBeVisible();
  const bankBefore=await page.evaluate(()=>localStorage.getItem("notation-app-songs"));
  const open=async()=>{await page.getByRole("button",{name:"Tools",exact:true}).click();await page.getByRole("button",{name:"Bass part review…"}).click();};
  await open();
  await expect(page.getByRole("dialog",{name:"Bass part"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Import bass reference pack"})).toBeVisible();
  await page.getByRole("dialog",{name:"Bass part"}).locator('input[type=file]').setInputFiles({name:"fixture.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(pack))});
  await expect(page.getByText("1 source charts; 1 unambiguous matches",{exact:false})).toBeVisible();
  await page.getByRole("button",{name:"Import & link matches"}).click();
  await expect(page.getByText("Likely counting difference",{exact:false})).toBeVisible();
  await expect.poll(()=>page.getByAltText(`Original bass chart for ${score.title}`).evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBe(12);
  await expect(page.getByText("Check symbols: Ab",{exact:true})).toBeVisible();
  await expect(page.getByText("Bass cue: Bass enters here only",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Full bass sheet"}).click();
  await expect(page.getByText("Bass cue: Bass enters here only",{exact:true})).toBeHidden();
  await page.getByRole("button",{name:"Back to comparison"}).click();
  await expect(page.getByText("Bass cue: Bass enters here only",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem("notation-app-songs"))).toBe(bankBefore);
  await page.getByText("Bass cue: Bass enters here only",{exact:true}).locator("..").getByRole("button",{name:"Highlight main section"}).click();
  await expect(page.locator('[data-bass-review-section="c2"]').getByRole("button",{name:"Bass review: Bass enters here only"})).toBeVisible();
  await expect(page.locator('[data-bass-review-section="c1"]').getByRole("button",{name:/Bass review:/})).toHaveCount(0);
  await page.getByRole("button",{name:"Clear bass highlight"}).click();
  await expect(page.getByRole("dialog",{name:"Bass part"})).toHaveCount(0);
  await page.reload(); await open();
  await expect(page.getByText("Check symbols: Ab",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem("notation-app-songs"))).toBe(bankBefore);
});
