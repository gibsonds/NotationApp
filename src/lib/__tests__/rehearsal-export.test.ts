import {expect,it,vi} from "vitest";
import {buildRehearsalArchive,localExportableTakes,MAX_REHEARSAL_EXPORT_BYTES} from "../rehearsal-export";
import type {RehearsalSession} from "../rehearsal-recording";
const take=(id:string,props:Partial<RehearsalSession>={}):RehearsalSession=>({id,owner:"account:a",state:"complete",startedAt:1000,bytes:3,chunks:1,bitrate:160000,mimeType:"audio/mp4",autoBackup:false,...props});
it("exports only current-account completed local rows and logs",()=>{
  expect(localExportableTakes([take("local"),take("removed",{localAudioRemoved:true}),take("live",{state:"recording"}),take("remote",{syncedEventsBytes:100,localAudioRemoved:true}),take("other",{owner:"account:b"})],"account:a").map(s=>s.id)).toEqual(["local","removed"]);
});
it("builds a readable ZIP32 archive with unchanged bytes, matching unique names and CRC",async()=>{
  const audio=vi.fn(async()=>new Blob(["abc"],{type:"audio/mp4"}));
  const log=vi.fn(async(_owner:string,id:string)=>new Blob([JSON.stringify({id})],{type:"application/json"}));
  const progress=vi.fn();
  const file=await buildRehearsalArchive("account:a",[take("one"),take("two"),take("three",{localAudioRemoved:true})],()=>{},progress,{audio,log});
  const bytes=new Uint8Array(await file.arrayBuffer()), view=new DataView(bytes.buffer),decoder=new TextDecoder();
  const names:string[]=[],payloads:string[]=[],crcs:number[]=[];let offset=0;
  while(view.getUint32(offset,true)===0x04034b50){
    const size=view.getUint32(offset+18,true),len=view.getUint16(offset+26,true);
    names.push(decoder.decode(bytes.slice(offset+30,offset+30+len)));
    payloads.push(decoder.decode(bytes.slice(offset+30+len,offset+30+len+size)));
    crcs.push(view.getUint32(offset+14,true));offset+=30+len+size;
  }
  expect(names).toEqual(["Rehearsal-1970-01-01T00-00-01-000Z.m4a","Rehearsal-1970-01-01T00-00-01-000Z-activity.json","Rehearsal-1970-01-01T00-00-01-000Z-2.m4a","Rehearsal-1970-01-01T00-00-01-000Z-2-activity.json","Rehearsal-1970-01-01T00-00-01-000Z-3-activity.json"]);
  expect(payloads).toEqual(["abc",'{"id":"one"}',"abc",'{"id":"two"}','{"id":"three"}']);
  expect(crcs[0]).toBe(0x352441c2);
  expect(view.getUint32(offset,true)).toBe(0x02014b50);
  expect(view.getUint32(bytes.length-22,true)).toBe(0x06054b50);
  expect(view.getUint16(bytes.length-12,true)).toBe(5);
  expect(audio).toHaveBeenCalledTimes(2);expect(log).toHaveBeenCalledTimes(3);
  expect(progress).toHaveBeenLastCalledWith(5,5);expect(file.type).toBe("application/zip");
});
it("bounds aggregate size before reading originals",async()=>{
  const read={audio:vi.fn(),log:vi.fn()};
  await expect(buildRehearsalArchive("account:a",[take("huge",{bytes:MAX_REHEARSAL_EXPORT_BYTES+1})],()=>{},()=>{},read)).rejects.toThrow("too large");
  expect(read.audio).not.toHaveBeenCalled();
});

it("stops preparing when the owning account changes; does not read subsequent files",async()=>{
  let valid=true;
  const read={audio:vi.fn(async()=>{valid=false;return new Blob(["abc"]);}),log:vi.fn(async()=>new Blob(["log"]))};
  await expect(buildRehearsalArchive("account:a",[take("a"),take("b")],()=>{
    if(!valid)throw Error("Account changed.");
  },()=>{},read)).rejects.toThrow("Account changed.");
  expect(read.audio).toHaveBeenCalledTimes(1);expect(read.log).not.toHaveBeenCalled();
});
