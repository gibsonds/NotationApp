import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RehearsalSession } from "../rehearsal-recording";
const mocks=vi.hoisted(()=>({put:vi.fn(),owner:"owner"}));
vi.mock("@/lib/auth",()=>({AUTH_ENABLED:true,COOKIE_SESSIONS:true,browserRequestHeaders:()=>({"x-notation-request":"1"}),getAccessToken:async()=>"session",getSnapshot:()=>({status:"signed-in",verifiedAccount:{sub:mocks.owner}})}));
vi.mock("@/lib/rehearsal-recording",()=>({
  MAX_REHEARSAL_BYTES:512*1024*1024,
  readAudio:async()=>new Blob(["fake audio"],{type:"audio/webm"}),
  readEventLog:async()=>new Blob(["[]"],{type:"application/json"}),putSession:mocks.put,
}));
const take={id:"ef94b924-76fb-4ce9-acdb-1a2edd34cb99",owner:"account:owner",state:"complete",bytes:10,startedAt:1,endedAt:2,mimeType:"audio/webm",autoBackup:false} as RehearsalSession;
const fetcher=vi.fn();
beforeEach(()=>{
  vi.resetModules();vi.stubEnv("NEXT_PUBLIC_API_BASE","/auth-api");vi.stubGlobal("fetch",fetcher);
  fetcher.mockReset().mockImplementation(async()=>new Response(JSON.stringify({saved:true})));
  mocks.put.mockReset();mocks.owner="owner";
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it("leaves a local-only take alone until expressly backed up without enabling automatic uploads",async()=>{
  const {backupRehearsal}=await import("../rehearsal-cloud");
  await backupRehearsal(take);
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({ready:true})));
  await backupRehearsal(take,"manual");
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(mocks.put).toHaveBeenCalledWith({...take,cloud:"saved"});
  expect(mocks.put).toHaveBeenLastCalledWith({...take,cloud:"saved",reportSynced:true});
});
it("does not request a backup for an unfinished or different account's take",async()=>{
  const {backupRehearsal}=await import("../rehearsal-cloud");
  await backupRehearsal({...take,state:"recording"},"manual");
  mocks.owner="other";
  await expect(backupRehearsal(take,"manual")).rejects.toThrow("owns this rehearsal");
  expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.put).not.toHaveBeenCalled();
});

const audioTake={...take,cloud:"saved" as const,mimeType:"audio/webm"};
const grantUrl="https://notation-charts-rehearsals-test.s3.us-east-1.amazonaws.com/accounts/"+"a".repeat(64)+"/rehearsals/"+take.id+"/recording.webm?grant=test";
it("plays a verified blob without widening CSP or forwarding credentials to S3",async()=>{
  const {loadTakeAudio}=await import("../rehearsal-cloud");
  const signal=new AbortController().signal;
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({audioUrl:grantUrl})))
    .mockResolvedValueOnce(new Response("0123456789",{headers:{"content-length":"10","content-type":"audio/webm"}}));
  const audio=await loadTakeAudio(audioTake,signal);
  expect(audio.size).toBe(10);
  expect(audio.type).toBe("audio/webm");
  expect(fetcher).toHaveBeenNthCalledWith(2,grantUrl,{credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal});
  expect(mocks.put).not.toHaveBeenCalled();
});
it("rejects mismatched cloud audio without touching the local take",async()=>{
  const {loadTakeAudio}=await import("../rehearsal-cloud");
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({audioUrl:grantUrl})))
    .mockResolvedValueOnce(new Response("0123456789",{headers:{"content-length":"10","content-type":"audio/mpeg"}}));
  await expect(loadTakeAudio(audioTake,new AbortController().signal)).rejects.toThrow("did not match");
  expect(mocks.put).not.toHaveBeenCalled();
});

it("registers already backed-up legacy audio without reuploading anything",async()=>{
  const {backupRehearsal}=await import("../rehearsal-cloud");
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ready:true})));
  await backupRehearsal(audioTake,"manual");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
    reportReceipt:true,bytes:10,mimeType:"audio/webm",startedAt:1,endedAt:2,
  });
  expect(mocks.put).toHaveBeenLastCalledWith({...audioTake,reportSynced:true});
});
it("keeps the S3 backup state when receipt registration is unavailable",async()=>{
  const {backupRehearsal}=await import("../rehearsal-cloud");
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(null,{status:503}));
  await expect(backupRehearsal(take,"manual")).rejects.toThrow("report sync is unavailable");
  expect(mocks.put).toHaveBeenCalledExactlyOnceWith({...take,cloud:"saved"});
});
it("reopens an owner-only catalog take and validates its private activity",async()=>{
  const {listSyncedRehearsals,loadSyncedRehearsalLog}=await import("../rehearsal-cloud");
  const signal=new AbortController().signal;
  const data=JSON.stringify({format:"charts-rehearsal-v1",session:{id:take.id,waveformPeaks:{bucketMs:1000,peaks:[null,1]},plannedSet:{title:"Set one",songs:["Unlinked title","Another song"]}},events:[
    {sessionId:take.id,seq:0,elapsedMs:1,wallTime:2,kind:"chart",title:"Set one"},
  ]});
  const eventsUrl=grantUrl.replace(/recording.webm/,"activity.json");
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({reports:[{id:take.id,startedAt:1,endedAt:2,bytes:10,mimeType:"audio/webm",eventsBytes:data.length}]})))
    .mockResolvedValueOnce(new Response(JSON.stringify({eventsUrl})))
    .mockResolvedValueOnce(new Response(data,{headers:{"content-length":String(data.length),"content-type":"application/json"}}));
  const [remote]=await listSyncedRehearsals(take.owner,signal);
  expect(remote).toMatchObject({id:take.id,owner:take.owner,localAudioRemoved:true,reportSynced:true});
  expect((await loadSyncedRehearsalLog(remote,signal))).toMatchObject({events:[{title:"Set one"}],waveformPeaks:{bucketMs:1000,peaks:[null,1]},plannedSet:{title:"Set one",songs:["Unlinked title","Another song"]}});
  expect(mocks.put).not.toHaveBeenCalled();
});

it("backs up a separate listening copy via verified write-once grants and a minimal private receipt",async()=>{
  const {backupListeningCopy}=await import("../rehearsal-cloud");
  const {makeListeningCopy}=await import("../rehearsal-listening-copy");
  const derivedId="48215389-88e9-4e2b-aeab-6d16ac87b19b";
  const copy=makeListeningCopy({...audioTake,reportSynced:true,rehearsalId:take.id,
    error:"private error",plannedSet:{title:"private title",songs:["private song"]}},
    derivedId,new Blob(["test"],{type:"audio/mp4"}),1234,"private filename.m4a");
  const prefix="https://notation-charts-rehearsals-test.s3.us-east-1.amazonaws.com/accounts/"+"a".repeat(64)+"/rehearsals/"+derivedId+"/";
  const headers={"Content-Type":"audio/mp4","If-None-Match":"*"};
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({saved:false,url:prefix+"recording.m4a",headers})))
    .mockResolvedValueOnce(new Response(null,{status:200}))
    .mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({saved:false,url:prefix+"activity.json",headers:{"Content-Type":"application/json","If-None-Match":"*"}})))
    .mockResolvedValueOnce(new Response(null,{status:200}))
    .mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({ready:true})));
  await backupListeningCopy(copy);
  expect(fetcher).toHaveBeenCalledTimes(7);
  expect(fetcher.mock.calls.every(([url])=>String(url).includes(derivedId))).toBe(true);
  expect(fetcher.mock.calls[1][1]).toMatchObject({method:"PUT",body:copy.audio,credentials:"omit",redirect:"error",headers});
  const archived=JSON.parse(await fetcher.mock.calls[4][1].body.text());
  expect(archived.events).toEqual([]);
  expect(archived.session).toMatchObject({id:derivedId,rehearsalId:derivedId,startedAt:1,endedAt:1235,bytes:4});
  expect(JSON.stringify(archived)).not.toMatch(/private|account:owner/);
  expect(JSON.parse(fetcher.mock.calls[6][1].body)).toEqual({
    reportReceipt:true,bytes:4,mimeType:"audio/mp4",startedAt:1,endedAt:1235,rehearsalId:derivedId,
  });
  expect(mocks.put).not.toHaveBeenCalled();
});
it("does not upload a processed file if authentication changed or the receipt does not verify",async()=>{
  const {backupListeningCopy}=await import("../rehearsal-cloud");
  const {makeListeningCopy}=await import("../rehearsal-listening-copy");
  const copy=makeListeningCopy({...audioTake,reportSynced:true},
    "48215389-88e9-4e2b-aeab-6d16ac87b19b",new Blob(["test"],{type:"audio/mp4"}),1234,"copy.m4a");
  mocks.owner="other";
  await expect(backupListeningCopy(copy)).rejects.toThrow("owns this rehearsal");
  expect(fetcher).not.toHaveBeenCalled();
  mocks.owner="owner";
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({saved:true})))
    .mockResolvedValueOnce(new Response(JSON.stringify({ready:false})));
  await expect(backupListeningCopy(copy)).rejects.toThrow("receipt was not registered");
});
