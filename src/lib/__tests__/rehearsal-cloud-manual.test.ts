import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RehearsalSession } from "../rehearsal-recording";
const mocks=vi.hoisted(()=>({put:vi.fn(),owner:"owner"}));
vi.mock("@/lib/auth",()=>({AUTH_ENABLED:true,COOKIE_SESSIONS:true,browserRequestHeaders:()=>({"x-notation-request":"1"}),getAccessToken:async()=>"session",getSnapshot:()=>({status:"signed-in",verifiedAccount:{sub:mocks.owner}})}));
vi.mock("@/lib/rehearsal-recording",()=>({
  MAX_REHEARSAL_BYTES:512*1024*1024,
  readAudio:async()=>new Blob(["fake audio"],{type:"audio/webm"}),
  readEventLog:async()=>new Blob(["[]"],{type:"application/json"}),putSession:mocks.put,
}));
const take={id:"ef94b924-76fb-4ce9-acdb-1a2edd34cb99",owner:"account:owner",state:"complete",bytes:10,autoBackup:false} as RehearsalSession;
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
  await backupRehearsal(take,"manual");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(mocks.put).toHaveBeenCalledWith({...take,cloud:"saved"});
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
