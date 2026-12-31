import {beforeEach,expect,it,vi} from "vitest";
const mock=vi.hoisted(()=>({ddb:vi.fn(),receipt:vi.fn(),range:vi.fn(),limit:vi.fn()}));
vi.mock("../ddb",()=>({TABLE:"charts",ddb:{send:mock.ddb}}));
vi.mock("../rehearsal-receipts",()=>({readOwnedRehearsalReceipt:mock.receipt}));
vi.mock("../rehearsal-backup",async original=>({...await original<typeof import("../rehearsal-backup")>(),readPrivateAudioRange:mock.range}));
vi.mock("../security",async original=>({...await original<typeof import("../security")>(),limitOperation:mock.limit}));
import {manageRehearsalShare,redeemRehearsalShare} from "../rehearsal-share";
import {RequestError} from "../security";

const id="12345678-1234-1234-1234-123456789abc";
const group="abcd5678-1234-1234-1234-123456789abc";
const receipt={id,rehearsalId:group,bytes:92*1024*1024,mimeType:"audio/wav",startedAt:1,endedAt:6000001};
const input={share:"create",group,title:"Band rehearsal",days:3,takeIds:[id],cues:[{take:0,ms:600,label:"Intro"}],confirmed:true};
beforeEach(()=>{
  mock.ddb.mockReset().mockResolvedValue({});
  mock.receipt.mockReset().mockResolvedValue(receipt);
  mock.range.mockReset().mockResolvedValue(Buffer.from("xx"));
  mock.limit.mockReset().mockResolvedValue(undefined);
});
async function generate(){
  const created=await manageRehearsalShare("alice",input);
  if(!("token" in created)||!created.token)throw new Error("Missing test token");
  const writes=mock.ddb.mock.calls[0][0].input.TransactItems;
  const granted=writes[0].Put.Item,active=writes[1].Put.Item;
  mock.ddb.mockImplementation(async command=>{
    const key=command.input.Key;
    if(key?.pk===granted.pk)return {Item:granted};
    if(key?.pk===active.pk)return {Item:active};
    return {};
  });
  return {token:created.token,granted,active};
}
it("requires affirmative permission and only accepts the authenticated owner’s receipt for one rehearsal",async()=>{
  await expect(manageRehearsalShare("alice",{...input,confirmed:false})).rejects.toThrow("confirm");
  await expect(manageRehearsalShare("alice",{...input,sub:"bob"})).rejects.toThrow("confirm");
  await expect(manageRehearsalShare("alice",{...input,cues:[{take:1,ms:0,label:"Other"}]})).rejects.toThrow("valid timestamp and take");
  mock.receipt.mockResolvedValueOnce({...receipt,rehearsalId:id});
  await expect(manageRehearsalShare("alice",input)).rejects.toThrow("not part");
  expect(mock.receipt).toHaveBeenLastCalledWith("alice",id);
  expect(mock.ddb).not.toHaveBeenCalled();
});
it("returns curated timestamps and take ordinals only; never storage URLs, private identifiers, or raw activity",async()=>{
  const {token,granted}=await generate();
  expect(JSON.stringify(granted)).not.toContain(token);
  const out=await redeemRehearsalShare({share:"open",token},"127.0.0.1");
  expect(out).toMatchObject({report:{title:"Band rehearsal",cues:input.cues,takes:[{bytes:receipt.bytes,mimeType:"audio/wav"}]}});
  const json=JSON.stringify(out);
  for(const sensitive of [group,id,"alice",token,"s3.","activity","durationMs","startedAt","endedAt"])expect(json).not.toContain(sensitive);
  expect(mock.range).not.toHaveBeenCalled();
});
it("gates range reads by current capability and validates lengths before S3",async()=>{
  const {token,active}=await generate();
  const audio={share:"audio",token,take:0,start:80000001,end:80000002};
  const response=await redeemRehearsalShare(audio,"127.0.0.1");
  expect(response).toEqual({audio:Buffer.from("xx"),mimeType:"audio/wav",range:"bytes 80000001-80000002/"+receipt.bytes});
  expect(mock.range).toHaveBeenCalledExactlyOnceWith("alice",id,receipt.bytes,"audio/wav",80000001,80000002);
  for(const bad of [{take:1},{end:receipt.bytes},{start:-1},{end:90000000}])
    await expect(redeemRehearsalShare({...audio,...bad},"127.0.0.1")).rejects.toMatchObject({statusCode:416});
  active.digest="different";  // a replacement or revocation invalidates this grant
  await expect(redeemRehearsalShare(audio,"127.0.0.1")).rejects.toMatchObject({statusCode:404});
  expect(mock.range).toHaveBeenCalledTimes(1);
});
it("checks expiry at read time; Dynamo's asynchronous TTL deletion is not authorization",async()=>{
  const {token,granted}=await generate();
  granted.ttl=Math.floor(Date.now()/1000)-1;
  await expect(redeemRehearsalShare({share:"open",token},"127.0.0.1")).rejects.toMatchObject({statusCode:404});
  expect(mock.range).not.toHaveBeenCalled();
});
it("bounds audio calls across IPs for the same link before fetching media",async()=>{
  const {token}=await generate();
  mock.limit.mockImplementation(async(_key:string,operation:string)=>{if(operation==="audio")throw new RequestError(429,"Limit reached.");});
  await expect(redeemRehearsalShare({share:"audio",token,take:0,start:0,end:1},"127.0.0.2")).rejects.toMatchObject({statusCode:429});
  expect(mock.limit).toHaveBeenCalledWith(expect.stringMatching(/^SHARE_LINK:[0-9a-f]{64}$/),"audio",450,3600);
  expect(mock.range).not.toHaveBeenCalled();
});
it("cannot revoke another account’s link by passing the known group",async()=>{
  const {active}=await generate();
  await manageRehearsalShare("bob",{share:"revoke",group});
  const deleted=mock.ddb.mock.calls.at(-1)![0].input.Key;
  expect(deleted).not.toEqual({pk:active.pk,sk:active.sk});
  expect(deleted.sk).toBe(group);
});

it("does not treat receipt wall time as the length of the shareable media",async()=>{
  mock.receipt.mockResolvedValueOnce({...receipt,endedAt:2});
  await expect(manageRehearsalShare("alice",input)).resolves.toMatchObject({active:true});
  const grant=mock.ddb.mock.calls[0][0].input.TransactItems[0].Put.Item;
  expect(grant.takes[0]).toEqual({id,bytes:receipt.bytes,mimeType:receipt.mimeType});
  expect(grant.cues).toEqual(input.cues);
});

it("projects only bounded published waveform levels and explicitly shared cue categories",async()=>{
  const {token,granted}=await generate();
  const wave={bucketMs:12000,audioDurationMs:5512701,peaks:[0,-1,255],privateSourceId:"do not emit"};
  granted.takes[0].waveform=wave;
  granted.cues=[{take:0,ms:6,label:"Spoken: More drive",kind:"spoken",privateChart:"never publish"}];
  const out=await redeemRehearsalShare({share:"open",token},"127.0.0.1");
  expect(out).toEqual({report:{title:input.title,expiresAt:granted.ttl*1000,
    cues:[{take:0,ms:6,label:"Spoken: More drive",kind:"spoken"}],
    takes:[{bytes:receipt.bytes,mimeType:receipt.mimeType,waveform:{bucketMs:12000,audioDurationMs:5512701,peaks:[0,-1,255]}}]}});
  for(const invalid of [{...wave,peaks:Array(513).fill(1)},{...wave,peaks:[1.2,0]},{...wave,peaks:[256]},{...wave,bucketMs:0}]){
    granted.takes[0].waveform=invalid;
    const out=await redeemRehearsalShare({share:"open",token},"127.0.0.1");
    expect(JSON.stringify(out)).not.toContain("waveform");
  }
  expect(mock.range).not.toHaveBeenCalled();
});

it("allows an owner to explicitly publish recording-only aggregate values without storing unapproved fields", async()=>{
  const wave={take:0,bucketMs:12500,audioDurationMs:5512701,peaks:[0,255]};
  await expect(manageRehearsalShare("alice",{...input,waveforms:[wave],confirmed:false})).rejects.toThrow("confirm");
  await expect(manageRehearsalShare("alice",{...input,waveforms:[{...wave,samples:[100,24]}]})).rejects.toThrow("Invalid share waveform");
  await expect(manageRehearsalShare("alice",{...input,waveforms:[wave]})).resolves.toMatchObject({active:true});
  const grant=mock.ddb.mock.calls.at(-1)![0].input.TransactItems[0].Put.Item;
  expect(grant.takes[0].waveform).toEqual({bucketMs:12500,audioDurationMs:5512701,peaks:[0,255]});
});

const updateWave={share:"waveform",group,takeId:id,bytes:receipt.bytes,mimeType:receipt.mimeType,confirmed:true,
  waveform:{bucketMs:20000,audioDurationMs:6000000,peaks:Array(300).fill(23)}};
it("adds only measured waveform evidence to the same active link with conditional transaction",async()=>{
  const {token,granted,active}=await generate();
  const before=JSON.stringify(granted),ownerBefore=JSON.stringify(active);
  await expect(manageRehearsalShare("alice",updateWave)).resolves.toEqual({active:true,expiresAt:granted.ttl*1000,waveformUpdated:true});
  const tx=mock.ddb.mock.calls.at(-1)![0].input.TransactItems;
  expect(tx).toHaveLength(2);
  expect(tx[0].ConditionCheck).toMatchObject({Key:{pk:active.pk,sk:active.sk},ExpressionAttributeValues:{":digest":active.digest,":ttl":active.ttl}});
  expect(tx[1].Update).toMatchObject({Key:{pk:granted.pk,sk:granted.sk},UpdateExpression:"SET #takes[0].#wave = :wave",
    ExpressionAttributeValues:{":wave":updateWave.waveform,":ttl":granted.ttl,":id":id,":bytes":receipt.bytes}});
  expect(JSON.stringify(granted)).toBe(before);
  expect(JSON.stringify(active)).toBe(ownerBefore);
  // Mock the successful update precisely, then redeem the same token.
  granted.takes[0].waveform=updateWave.waveform;
  expect(await redeemRehearsalShare({share:"open",token},"127.0.0.1")).toEqual({report:{
    title:input.title,cues:input.cues,expiresAt:granted.ttl*1000,takes:[{bytes:receipt.bytes,mimeType:receipt.mimeType,waveform:updateWave.waveform}],
  }});
});
it("rejects mismatched identity, byte size, mime, duration, incomplete peaks, and extra fields",async()=>{
  await generate();
  for(const change of [{takeId:group},{bytes:4},{mimeType:"audio/mp4"},{confirmed:false},{title:"changed"},
    {waveform:{...updateWave.waveform,audioDurationMs:8000000,peaks:Array(400).fill(1)}},
    {waveform:{...updateWave.waveform,peaks:[1]}},
    {waveform:{...updateWave.waveform,peaks:Array(300).fill(-1)}},
    {waveform:{...updateWave.waveform,raw:"private"}}]){
    await expect(manageRehearsalShare("alice",{...updateWave,...change})).rejects.toThrow();
  }
  mock.receipt.mockResolvedValueOnce({...receipt,bytes:4});
  await expect(manageRehearsalShare("alice",updateWave)).rejects.toThrow("private receipt");
  expect(mock.ddb.mock.calls.filter(([command])=>command.input.TransactItems)).toHaveLength(1);
});
it("cannot update a revoked, expired, replaced or another user's share",async()=>{
  const {granted,active}=await generate();
  await expect(manageRehearsalShare("bob",updateWave)).rejects.toMatchObject({statusCode:404});
  const origDigest=active.digest;
  active.digest="f".repeat(64);
  await expect(manageRehearsalShare("alice",updateWave)).rejects.toMatchObject({statusCode:404});
  active.digest=origDigest;
  active.ttl=granted.ttl=Math.floor(Date.now()/1000)-1;
  await expect(manageRehearsalShare("alice",updateWave)).rejects.toMatchObject({statusCode:404});
  active.ttl=granted.ttl=Math.floor(Date.now()/1000)+10;
  mock.ddb.mockImplementation(async command=>{
    const key=command.input.Key;
    if(key?.pk===active.pk)return {Item:active};
    if(key?.pk===granted.pk)return {Item:granted};
    if(command.input.TransactItems)throw Object.assign(new Error("revoked concurrently"),{name:"TransactionCanceledException"});
    return {};
  });
  await expect(manageRehearsalShare("alice",updateWave)).rejects.toMatchObject({statusCode:404});
});
