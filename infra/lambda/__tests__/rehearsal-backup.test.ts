import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("@aws-sdk/credential-provider-node",()=>({
  defaultProvider:()=>async()=>({accessKeyId:"TESTACCESSKEY",secretAccessKey:"test-secret-not-a-real-credential"}),
}));
import {readCombinedReview,readTakeAudio,rehearsalBackup,recordingObjectKey,validateBackup} from "../rehearsal-backup";
const id="12345678-1234-1234-1234-123456789abc";
const request={kind:"audio",bytes:144000000,mimeType:"audio/mp4"};
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe("private recording backups",()=>{
  it("derives immutable account-specific destinations",()=>{
    const spec=validateBackup(id,request);
    expect(spec.filename).toBe("recording.m4a");
    expect(recordingObjectKey("alice",id,spec)).not.toBe(recordingObjectKey("bob",id,spec));
    expect(recordingObjectKey("alice",id,spec)).toMatch(/^accounts\/[a-f0-9]{64}\/rehearsals\/12345678-1234-1234-1234-123456789abc\/recording\.m4a$/);
  });
  it("rejects client-controlled keys, oversized files, invalid MIME, and traversal",()=>{
    expect(()=>validateBackup("../secret",request)).toThrow();
    expect(()=>validateBackup(id,{...request,key:"other-user"})).toThrow();
    expect(()=>validateBackup(id,{...request,bytes:600*1024*1024})).toThrow();
    expect(()=>validateBackup(id,{...request,mimeType:"text/html"})).toThrow();
    expect(()=>validateBackup(id,{...request,bytes:1.5})).toThrow();
    expect(()=>validateBackup(id,{kind:"events",bytes:100,mimeType:"audio/mp4"})).toThrow();
  });
  it("returns an expiring, conditional PUT with signed size and type",async()=>{
    vi.stubEnv("REHEARSAL_BUCKET","notation-charts-rehearsals-test");
    vi.stubEnv("AWS_REGION","us-east-1");
    const f=vi.fn().mockResolvedValue(new Response(null,{status:404}));
    vi.stubGlobal("fetch",f);
    const result=await rehearsalBackup("alice",id,request);
    expect(result.saved).toBe(false);
    if(!("url" in result)||!result.url)throw new Error("No grant");
    const url=new URL(result.url);
    expect(url.hostname).toBe("notation-charts-rehearsals-test.s3.us-east-1.amazonaws.com");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("1200");
    const headers=url.searchParams.get("X-Amz-SignedHeaders");
    for(const h of ["content-length","content-type","if-none-match","x-amz-content-sha256"])expect(headers?.split(";")).toContain(h);
    expect(result.headers?.["if-none-match"]).toBe("*");
    expect(f.mock.calls[0][1].method).toBe("HEAD");
  });
  it("verifies existing objects without permitting overwrites or a false success",async()=>{
    vi.stubEnv("REHEARSAL_BUCKET","notation-charts-rehearsals-test");
    vi.stubEnv("AWS_REGION","us-east-1");
    const f=vi.fn().mockResolvedValue(new Response(null,{status:200,headers:{"content-length":String(request.bytes),"content-type":"audio/mp4"}}));
    vi.stubGlobal("fetch",f);
    expect(await rehearsalBackup("alice",id,{...request,verifyOnly:true})).toEqual({saved:true});
    await expect(rehearsalBackup("alice",id,{...request,bytes:2})).rejects.toThrow("different backup");
    f.mockResolvedValue(new Response(null,{status:404}));
    await expect(rehearsalBackup("alice",id,{...request,verifyOnly:true})).rejects.toThrow("not been verified");
  });
});

describe("combined review retrieval",()=>{
  it("signs only the caller’s report and audio, for ten minutes, with no-store",async()=>{
    vi.stubEnv("REHEARSAL_BUCKET","notation-charts-rehearsals-test");
    vi.stubEnv("AWS_REGION","us-east-1");
    const body=JSON.stringify({id,format:"charts-combined-review-v1"});
    const f=vi.fn().mockImplementation(async()=>new Response(body,{headers:{"content-length":String(body.length)}}));
    vi.stubGlobal("fetch",f);
    const a=await readCombinedReview("alice",id,{review:true});
    const b=await readCombinedReview("bob",id,{review:true});
    expect(a.manifest.id).toBe(id);
    expect(new URL(a.audioUrl).pathname).not.toBe(new URL(b.audioUrl).pathname);
    expect(new URL(a.audioUrl).searchParams.get("X-Amz-Expires")).toBe("600");
    expect(new URL(a.audioUrl).searchParams.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
    expect(new URL(a.audioUrl).searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(f.mock.calls[0][0]).toContain(recordingObjectKey("alice",id,validateBackup(id,{kind:"events",mimeType:"application/json",bytes:1})));
    await expect(readCombinedReview("alice",id,{review:true,key:"other"})).rejects.toThrow("Unexpected review field");
  });
  it("does not sign an audio URL for absent or non-combined reports",async()=>{
    vi.stubEnv("REHEARSAL_BUCKET","notation-charts-rehearsals-test");
    vi.stubEnv("AWS_REGION","us-east-1");
    const f=vi.fn().mockResolvedValue(new Response(null,{status:403}));
    vi.stubGlobal("fetch",f);
    await expect(readCombinedReview("alice",id,{review:true})).rejects.toThrow("No combined report");
    f.mockImplementation(async()=>new Response('{"format":"charts-rehearsal-v1"}',{headers:{"content-length":"32"}}));
    await expect(readCombinedReview("alice",id,{review:true})).rejects.toThrow();
  });
});

it("grants raw audio only after verifying the caller's exact backup",async()=>{
  vi.stubEnv("REHEARSAL_BUCKET","notation-charts-rehearsals-test");
  vi.stubEnv("AWS_REGION","us-east-1");
  const spec={takeAudio:true,bytes:request.bytes,mimeType:request.mimeType};
  const f=vi.fn().mockResolvedValueOnce(new Response(null,{status:200,headers:{"content-length":String(request.bytes),"content-type":request.mimeType}}))
    .mockResolvedValueOnce(new Response(null,{status:403}));
  vi.stubGlobal("fetch",f);
  const {audioUrl}=await readTakeAudio("alice",id,spec);
  const u=new URL(audioUrl);
  expect(u.pathname).toBe("/"+recordingObjectKey("alice",id,validateBackup(id,request)));
  expect(u.searchParams.get("X-Amz-Expires")).toBe("600");
  expect(f.mock.calls[0][1].method).toBe("HEAD");
  await expect(readTakeAudio("bob",id,spec)).rejects.toThrow("not been verified");
  await expect(readTakeAudio("alice",id,{...spec,key:"other"})).rejects.toThrow("Unexpected");
});
