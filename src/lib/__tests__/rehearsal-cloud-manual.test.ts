import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RehearsalSession } from "../rehearsal-recording";
const mocks=vi.hoisted(()=>({put:vi.fn(),owner:"owner"}));
vi.mock("@/lib/auth",()=>({AUTH_ENABLED:true,COOKIE_SESSIONS:true,browserRequestHeaders:()=>({"x-notation-request":"1"}),getAccessToken:async()=>"session",getSnapshot:()=>({status:"signed-in",verifiedAccount:{sub:mocks.owner}})}));
vi.mock("@/lib/rehearsal-recording",()=>({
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
