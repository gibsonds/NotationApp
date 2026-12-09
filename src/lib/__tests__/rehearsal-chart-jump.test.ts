import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readPerformRehearsalSection, readRehearsalChartNotes, rehearsalChartOwner, rehearsalChartTarget,
  requestRehearsalChartJump, saveRehearsalChartNote, subscribeRehearsalChartJump } from "../rehearsal-chart-jump";
import { ScoreSchema } from "../schema";

const auth=vi.hoisted(()=>({
  current:true,
  status:"signed-in",
  verifiedAccount:{sub:"david"},
  activeSongbookId:"book",
  memberships:[{songbookId:"book",role:"viewer"},{songbookId:"other",role:"owner"}],
}));
vi.mock("../auth",()=>({AUTH_ENABLED:true,getSnapshot:()=>auth}));
vi.mock("../songbook-storage",()=>({
  songbookScopeIsCurrent:()=>auth.current,
  songbookStorageKey:(k:string)=>"scoped:"+auth.verifiedAccount.sub+":"+auth.activeSongbookId+":"+k,
}));
const request={chartId:"saved",bookId:"book",elapsedMs:12345,sessionId:"take-a",owner:"account:david",sectionId:"chorus",addAnnotation:true};
beforeEach(()=>{const data=new Map<string,string>();
  vi.stubGlobal("localStorage",{
    get length(){return data.size;},
    getItem:(key:string)=>data.get(key)??null,
    setItem:(key:string,value:string)=>data.set(key,value),
    key:(index:number)=>[...data.keys()][index]??null,
  }); auth.current=true; auth.status="signed-in"; auth.verifiedAccount.sub="david"; auth.activeSongbookId="book";});

afterEach(()=>vi.unstubAllGlobals());

it("returns the chart view’s synchronous result and ignores invalid positions",()=>{
  expect(requestRehearsalChartJump(request).ok).toBe(false);
  const listener=vi.fn(()=>({ok:false as const,message:"Not in this songbook."}));
  const unsubscribe=subscribeRehearsalChartJump(listener);
  try {
    expect(requestRehearsalChartJump({...request,elapsedMs:NaN}).ok).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(requestRehearsalChartJump(request)).toEqual({ok:false,message:"Not in this songbook."});
    expect(listener).toHaveBeenCalledExactlyOnceWith(request);
  } finally {unsubscribe();}
});

it("opens an exact chart without losing in-progress edits and rejects ambiguous legacy score IDs",()=>{
  const score=ScoreSchema.parse({id:"old-id",title:"Original"});
  const songs=[{id:"saved",title:score.title,savedAt:1,score}];
  expect(rehearsalChartTarget("saved",songs,{chartId:"saved",score:{...score,title:"Editing now"}}))
    .toMatchObject({id:"saved",alreadyOpen:true,score:{title:"Editing now"}});
  expect(rehearsalChartTarget("old-id",songs,{chartId:null,score:null})).toMatchObject({id:"saved",alreadyOpen:false});
  expect(rehearsalChartTarget("old-id",[...songs,{...songs[0],id:"copied"}],{chartId:"saved",score})).toBeNull();
  expect(rehearsalChartTarget("Original",songs,{score:null})).toBeNull();
});

it("enforces current identity and book, and saves notes separately from the chart",()=>{
  expect(rehearsalChartOwner("other")).toBeNull();
  expect(rehearsalChartOwner(undefined)).toBeNull();
  expect(saveRehearsalChartNote({...request,bookId:"other"},"not in this book")).toBe(false);
  expect(saveRehearsalChartNote({...request,owner:"account:wrong"},"not this owner")).toBe(false);
  expect(saveRehearsalChartNote(request,"   ")).toBe(false);
  expect(localStorage.length).toBe(0);
  expect(saveRehearsalChartNote(request,"  Try the chorus a step down.  ")).toBe(true);
  expect(readRehearsalChartNotes("saved","book")).toEqual([{
    id:expect.any(String),sessionId:"take-a",atMs:12345,sectionId:"chorus",text:"Try the chorus a step down.",
  }]);
  expect(readRehearsalChartNotes("copied","book")).toEqual([]);
  expect(localStorage.key(0)).toMatch(/^scoped:david:book:notation-app-private-rehearsal-chart-notes:/);
  auth.verifiedAccount.sub="someone-else";
  expect(readRehearsalChartNotes("saved","book")).toEqual([]);
  expect(saveRehearsalChartNote(request,"not mine")).toBe(false);
  auth.current=false;
  expect(rehearsalChartOwner("book")).toBeNull();
});

it("uses an on-screen semantic section rather than an off-page match or scroll pixel count",()=>{
  const frame=document.createElement("div");
  vi.spyOn(frame,"getBoundingClientRect").mockReturnValue(new DOMRect(0,100,810,900));
  const items=[
    {sectionId:"off-page",label:"Old chorus",box:new DOMRect(-810,375,400,100)},
    {sectionId:"verse",label:"Verse",box:new DOMRect(0,110,400,110)},
    {sectionId:"chorus",label:"Chorus",box:new DOMRect(0,375,400,100)},
  ];
  for(const item of items) {
    const node=document.createElement("section");
    node.dataset.rehearsalSection=item.sectionId;
    node.dataset.rehearsalSectionLabel=item.label;
    vi.spyOn(node,"getBoundingClientRect").mockReturnValue(item.box);
    frame.append(node);
  }
  expect(readPerformRehearsalSection(frame)).toEqual({sectionId:"chorus",sectionLabel:"Chorus"});
});
