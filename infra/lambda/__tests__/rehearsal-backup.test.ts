import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("@aws-sdk/credential-provider-node",()=>({
  defaultProvider:()=>async()=>({accessKeyId:"TESTACCESSKEY",secretAccessKey:"test-secret-not-a-real-credential"}),
}));
import {rehearsalBackup,recordingObjectKey,validateBackup} from "../rehearsal-backup";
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
