import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {expect,it,vi} from "vitest";

it("accepts a playback capability only from its exact same-origin report page",()=>{
  const origin="https://charts.test";
  const page=origin+"/shared-rehearsal/";
  const listeners=new Map<string,(event:unknown)=>void>();
  runInNewContext(readFileSync("public/shared-rehearsal/playback-worker.js","utf8"),{
    URL,Date,self:{location:{origin},registration:{scope:page},
      addEventListener:(name:string,fn:(e:unknown)=>void)=>listeners.set(name,fn)},
  });
  const onMessage=listeners.get("message")!;
  const output=vi.fn();
  const data={type:"open",api:"/rehearsals/shared-listen/backup",token:"A".repeat(43),
    takes:[{mimeType:"audio/wav",bytes:4000}],expiresAt:Date.now()+60000};
  const common={data,ports:[{postMessage:output}]};
  for(const message of [
    {origin:"",source:{id:"empty",url:page}},
    {source:{id:"missing",url:page}},
    {origin:"null",source:{id:"opaque",url:page}},
    {origin:"https://elsewhere.test",source:{id:"other",url:page}},
    {origin,source:{id:"false-scope",url:"https://elsewhere.test/shared-rehearsal/"}},
    {origin,source:{id:"different-page",url:origin+"/"}},
  ]) onMessage({...common,...message});
  expect(output).not.toHaveBeenCalled();
  onMessage({...common,origin,source:{id:"actual-report-page",url:page}});
  expect(output).toHaveBeenCalledExactlyOnceWith(true);
});
