import {expect,it} from "vitest";
import {automaticKey,draftCues,draftKey,listeningSuggestions} from "../rehearsal-draft";
import type {RehearsalEvent,RehearsalSession} from "../rehearsal-recording";

const take:RehearsalSession={
  id:"aaaaaaaa-1111-4444-8000-222222222222",owner:"account:one",rehearsalId:"eeeeeeee-1111-4444-8000-222222222222",
  state:"complete",startedAt:1,endedAt:4853001,bytes:100,mimeType:"audio/mp4",autoBackup:true,chunks:2,bitrate:160000,
  plannedSet:{title:"Private set",songs:["Never played"]},error:"Private note",
  processing:{status:"ready",balance:"centered",bytes:120,activityMs:4853000,partial:true,
    waveform:{audioDurationMs:969000,bucketMs:2000,peaks:[90,0]}},
};
const late={...take,id:"bbbbbbbb-1111-4444-8000-222222222222"};
it("only suggests observed chart openings and explicit marks inside captured audio",()=>{
  const events:RehearsalEvent[]=[
    {kind:"chart",elapsedMs:0,title:"Private set list"},
    {kind:"chart",elapsedMs:2200,title:"Fixture\nchart",bookId:"private",chartId:"private"},
    {kind:"outside-chart",elapsedMs:10000},
    {kind:"chart",elapsedMs:12000,title:"Background activity"},
    {kind:"back-in-charts",elapsedMs:20000},
    {kind:"marker",elapsedMs:968999,sectionLabel:"Finale"},
    {kind:"chart",elapsedMs:969000,title:"Beyond audio"},
    {kind:"marker",elapsedMs:969000},
    {kind:"stop",elapsedMs:4853000},
  ].map((row,seq)=>({...row,kind:row.kind as RehearsalEvent["kind"],seq,sessionId:take.id,wallTime:row.elapsedMs+1}));
  expect(listeningSuggestions(take,events)).toBe("0:02 | Chart: Fixture chart\n16:08 | Pick: Finale");
  expect(listeningSuggestions(late,events)).toBe("");
  expect(listeningSuggestions({...take,processing:{status:"queued"}},events)).toBe("");
  expect(listeningSuggestions(take,[])).toBe("");
});

it("preserves edited and intentionally empty timestamps when an earlier take arrives late",()=>{
  for(const key of [automaticKey(take.owner),draftKey(take)])expect(key).toMatch(/^notationapp-/);
  expect(automaticKey(take.owner)).not.toBe(automaticKey("account:two"));
  expect(draftKey(take)).not.toBe(draftKey({...take,owner:"account:two"}));
  const text={[late.id]:"",[take.id]:"4:20 | Spoken: Check this section"};
  expect(draftCues([take],text)).toEqual([{take:0,ms:260000,kind:"spoken",label:"Check this section"}]);
  expect(draftCues([late,take],text)).toEqual([{take:1,ms:260000,kind:"spoken",label:"Check this section"}]);
  expect(()=>draftCues([late,take],{[take.id]:""})).toThrow("Wait");
  expect(()=>draftCues([take],{[take.id]:"16:09 | Pick: End"})).toThrow("at or after");
  const many=Array(21).fill("0:15 | Chart: A").join("\n");
  expect(()=>draftCues([late,take],{[take.id]:many,[late.id]:many})).toThrow("40");
});
