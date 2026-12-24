import {expect,it} from "vitest";
import {makeListeningCopy,inspectListeningCopy} from "../rehearsal-listening-copy";
import type {RehearsalSession} from "../rehearsal-recording";
import {parseSharedCues} from "../shared-rehearsal-report";

const source:RehearsalSession={id:"ef94b924-76fb-4ce9-acdb-1a2edd34cb99",rehearsalId:"ef94b924-76fb-4ce9-acdb-1a2edd34cb99",owner:"account:owner",
  startedAt:1000,endedAt:10000,state:"complete",bytes:5,chunks:1,mimeType:"audio/mp4",autoBackup:false,bitrate:160000,reportSynced:true};
const id="48215389-88e9-4e2b-aeab-6d16ac87b19b",audio=new Blob(["synthetic"],{type:"audio/mp4"});
it("creates a separate private take; refuses to write over an original or use a local-only source",()=>{
  expect(makeListeningCopy(source,id,audio,3000,"copy.m4a").session).toMatchObject({id,rehearsalId:id,owner:source.owner,startedAt:1000,endedAt:4000,bytes:audio.size});
  expect(()=>makeListeningCopy(source,source.id,audio,3000,"copy.m4a")).toThrow();
  expect(()=>makeListeningCopy({...source,reportSynced:false},id,audio,3000,"copy.m4a")).toThrow();
  expect(()=>makeListeningCopy(source,id,audio,0,"copy.m4a")).toThrow();
});
it("rejects files without the right format before trying to load media",async()=>{
  await expect(inspectListeningCopy(new File(["not audio"],"test.m4a"))).rejects.toThrow("not an M4A");
  await expect(inspectListeningCopy(new File(["test"],"test.mp4"))).rejects.toThrow("Choose a nonempty M4A");
});
it("parses selected report cues but never accepts a timestamp outside a processed file",()=>{
  expect(parseSharedCues("1 | 0:02 | Spoken: fixture",1,3001)).toEqual([{take:0,ms:2000,kind:"spoken",label:"fixture"}]);
  expect(()=>parseSharedCues("1 | 0:03 | Pick: end",1,3000)).toThrow("at or after");
  expect(()=>parseSharedCues("2 | 0:02 | wrong take",1,3000)).toThrow("valid timestamp and take");
  expect(()=>parseSharedCues("1 | 0:60 | invalid seconds",1,3000)).toThrow();
  expect(parseSharedCues("2 | 123:45 | Chart: original",2)).toEqual([{take:1,ms:7425000,kind:"chart",label:"original"}]);
});
