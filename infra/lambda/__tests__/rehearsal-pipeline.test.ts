// @vitest-environment node
import {randomUUID} from "node:crypto";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type {DynamoDBStreamEvent} from "aws-lambda";
const mock=vi.hoisted(()=>({send:vi.fn(),fetch:vi.fn(),copy:vi.fn()}));
vi.mock("../ddb",()=>({TABLE:"reports",ddb:{send:mock.send}}));
vi.mock("@aws-sdk/credential-provider-node",()=>({defaultProvider:()=>async()=>({accessKeyId:"local",secretAccessKey:"local"})}));
vi.mock("../rehearsal-media",async original=>({...await original<typeof import("../rehearsal-media")>(),makePrivateCopy:mock.copy}));
import {captureHeader,recordingOwner} from "../rehearsal-backup";
import {confirmCapture,jobKey,prepareCapture,readJob,reportKey,retryCapture,validateActivity,type Job} from "../rehearsal-capture";
import {meter,mixFor} from "../rehearsal-media";
import {handler} from "../rehearsal-worker";

const pk=recordingOwner("owner"),id=randomUUID(),rehearsalId=randomUUID(),registration=randomUUID();
const details={startedAt:1000,endedAt:4854000,bytes:20,mimeType:"audio/mp4",rehearsalId};
const session={...details,id,automaticReport:true,autoBackup:true,chunks:4,state:"complete"};
const event={sessionId:id,kind:"stop",wallTime:4854000,seq:1,elapsedMs:4853000};
const log={format:"charts-rehearsal-v1",session,events:[event]};
const data=JSON.stringify(log);
const source={id,...details,eventsBytes:Buffer.byteLength(data)};
const job:Job={...jobKey(pk,id),phase:"waiting",source,registration,created:1,due:2,attempts:0};
const prepare={prepareCapture:true,...details,eventsBytes:source.eventsBytes};
const delivery={eventName:"MODIFY" as const,eventSource:"aws:dynamodb",
  dynamodb:{Keys:{pk:{S:pk},sk:{S:job.sk}},NewImage:{phase:{S:"queued"}}}};
beforeEach(()=>{
  vi.stubEnv("REHEARSAL_JOBS_TABLE","jobs");
  vi.stubEnv("REHEARSAL_PROCESSING_OWNERS",pk);
  vi.stubEnv("REHEARSAL_BUCKET","notation-charts-rehearsals-fixture");vi.stubEnv("AWS_REGION","us-east-1");
  mock.send.mockReset().mockResolvedValue({});mock.copy.mockReset();
  mock.fetch.mockReset().mockResolvedValue(new Response(null,{status:403}));
  vi.stubGlobal("fetch",mock.fetch);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

it("fails closed without an enabled owner and rejects derivatives and client-selected provenance",async()=>{
  for(const fields of [{rehearsalId:id},{rehearsalId:undefined},{mimeType:"audio/mpeg"},{origin:"capture-v1"},{owner:pk},{eventsBytes:0}]){
    await expect(prepareCapture("owner",id,{...prepare,...fields})).rejects.toMatchObject({statusCode:400});
  }
  await expect(prepareCapture("other",id,prepare)).rejects.toMatchObject({statusCode:403});
  vi.stubEnv("REHEARSAL_JOBS_TABLE","reports");
  await expect(prepareCapture("owner",id,prepare)).rejects.toMatchObject({statusCode:403});
  vi.stubEnv("REHEARSAL_JOBS_TABLE","jobs");vi.stubEnv("REHEARSAL_PROCESSING_OWNERS","");
  await expect(readJob(pk,id)).resolves.toBeUndefined();
  expect(mock.send).not.toHaveBeenCalled();expect(mock.fetch).not.toHaveBeenCalled();
});

it("only registers unused takes and never regenerates a registration on retry",async()=>{
  await expect(prepareCapture("owner",id,prepare)).resolves.toEqual({prepared:true});
  const [receipt,pending]=mock.send.mock.calls[1][0].input.TransactItems;
  expect(receipt.ConditionCheck).toMatchObject({TableName:"reports",Key:reportKey(pk,id),ConditionExpression:"attribute_not_exists(pk)"});
  expect(pending.Put.Item).toMatchObject({...jobKey(pk,id),queue:"verify#"+pk,phase:"waiting",source,attempts:0});
  expect(pending.Put.Item.registration).toMatch(/^[a-f0-9-]{36}$/);
  mock.send.mockResolvedValue({Item:pending.Put.Item});
  await expect(prepareCapture("owner",id,prepare)).resolves.toEqual({prepared:true});
  await expect(prepareCapture("owner",id,{...prepare,startedAt:1001})).rejects.toMatchObject({statusCode:409});
  expect(mock.fetch).toHaveBeenCalledTimes(2);
});

it("requires the exact finalized recorder archive, ordered events and matching session",()=>{
  expect(validateActivity(log,source)).toEqual({activityMs:event.elapsedMs,interrupted:false});
  for(const fields of [{id:randomUUID()},{rehearsalId:id},{chunks:0},{autoBackup:false},{automaticReport:false},
    {state:"recording"},{localAudioRemoved:true},{bytes:10},{mimeType:"audio/webm"}]){
    expect(()=>validateActivity({...log,session:{...session,...fields}},source)).toThrow();
  }
  for(const events of [[],[event,event],[event,{...event,seq:2,elapsedMs:10}],[{...event,kind:"audio"}],
    [{...event,sessionId:randomUUID()}],[{...event,elapsedMs:86400001}],[{...event,title:2}]]){
    expect(()=>validateActivity({...log,events},source)).toThrow();
  }
  expect(validateActivity({...log,events:[{...event,kind:"marker"}]},source).interrupted).toBe(true);
  expect(validateActivity({...log,session:{...session,state:"interrupted"}},source).interrupted).toBe(true);
});

function object(events:boolean,marker=registration,body?:string){
  return new Response(body,{headers:{"content-length":String(events?source.eventsBytes:source.bytes),
    "content-type":events?"application/json":source.mimeType,[captureHeader]:marker}});
}
it("co-commits the receipt and pending work only after two matching objects and a validated log",async()=>{
  mock.fetch.mockResolvedValueOnce(object(false,randomUUID())).mockResolvedValueOnce(object(true));
  await expect(confirmCapture(job)).rejects.toMatchObject({statusCode:409});
  mock.fetch.mockResolvedValueOnce(object(false)).mockResolvedValueOnce(object(true)).mockResolvedValueOnce(object(true,registration,"{}"));
  await expect(confirmCapture(job)).rejects.toMatchObject({statusCode:409});
  expect(mock.send).not.toHaveBeenCalled();
  mock.fetch.mockResolvedValueOnce(object(false)).mockResolvedValueOnce(object(true)).mockResolvedValueOnce(object(true,registration,data));
  await expect(confirmCapture(job)).resolves.toEqual({ready:true});
  expect(mock.send).toHaveBeenCalledOnce();
  const [write,update]=mock.send.mock.calls[0][0].input.TransactItems;
  expect(write.Put.Item).toEqual({...reportKey(pk,id),...source,origin:"capture-v1",activity:{activityMs:event.elapsedMs,interrupted:false},processing:{status:"queued"}});
  expect(update.Update).toMatchObject({Key:jobKey(pk,id),TableName:"jobs",ExpressionAttributeValues:{":id":registration,":work":"process#"+pk}});
  expect(update.Update.ConditionExpression).toContain("phase = :waiting");
});

it("ignores object notifications, malformed records, foreign partitions, legacy entries and early deliveries",async()=>{
  await handler({Records:[{eventSource:"aws:s3"},{...delivery,eventName:"INSERT"},{...delivery,dynamodb:{NewImage:{}}},
    {...delivery,dynamodb:{...delivery.dynamodb,Keys:{pk:{S:recordingOwner("other")},sk:{S:job.sk}}}}]} as DynamoDBStreamEvent);
  expect(mock.send).not.toHaveBeenCalled();
  for(const Item of [undefined,job,{...job,phase:"ready"},{...job,phase:"queued",due:Date.now()+60000}]){
    mock.send.mockResolvedValueOnce({Item});
    await handler({Records:[delivery]});
  }
  expect(mock.send).toHaveBeenCalledTimes(4);
  expect(mock.copy).not.toHaveBeenCalled();expect(mock.fetch).not.toHaveBeenCalled();
});

it("persists partial results behind the current lease and exact original receipt",async()=>{
  mock.send.mockResolvedValueOnce({Item:{...job,phase:"queued"}}).mockResolvedValueOnce({})
    .mockResolvedValueOnce({Item:{...source,origin:"capture-v1",processing:{status:"queued"},activity:{activityMs:event.elapsedMs,interrupted:false}}});
  mock.fetch.mockResolvedValueOnce(object(true));
  mock.copy.mockResolvedValue({bytes:12,balance:"centered",damaged:false,waveform:{audioDurationMs:969000,bucketMs:2000,peaks:[39]}});
  await handler({Records:[delivery]});
  const lease=mock.send.mock.calls[1][0].input.ExpressionAttributeValues[":lease"];
  const [work,report]=mock.send.mock.calls[3][0].input.TransactItems;
  expect(work.Update.ConditionExpression).toContain("#lease = :lease");
  expect(work.Update.ExpressionAttributeValues[":lease"]).toEqual(lease);
  expect(report.Update.ExpressionAttributeValues[":result"]).toMatchObject({status:"ready",partial:true,activityMs:event.elapsedMs});
  expect(report.Update.UpdateExpression).toBe("SET processing = :result");
});

it("accepts a concurrent retry only when the same registration has progressed",async()=>{
  const race=Object.assign(new Error("Race"),{name:"TransactionCanceledException"});
  const retry=(current:Job)=>{
    mock.send.mockResolvedValueOnce({Item:{...job,phase:"failed"}}).mockRejectedValueOnce(race).mockResolvedValueOnce({Item:current});
    return retryCapture("owner",id,{retryProcessing:true});
  };
  await expect(retry({...job,phase:"running"})).resolves.toEqual({accepted:true});
  await expect(retry({...job,phase:"failed"})).rejects.toMatchObject({statusCode:409});
  await expect(retry({...job,phase:"queued",registration:randomUUID()})).rejects.toMatchObject({statusCode:409});
});

it("meters split PCM frames, preserves good stereo and rejects incomplete or nonfinite samples",()=>{
  const samples=(l:number,r:number)=>{
    const pcm=Buffer.alloc(800);
    for(let i=0;i<pcm.length;i+=8){pcm.writeFloatLE(l,i);pcm.writeFloatLE(r,i+4);}
    return pcm;
  };
  for(const [l,r,balance] of [[0,0,"silent"],[0.7,0.6,"stereo"],[0,0.8,"centered"],[0.5,-0.2,"centered"]] as const){
    const m=meter(),pcm=samples(l,r);
    m.write(pcm.subarray(0,13));m.write(pcm.subarray(13));
    expect(m.finish().frames).toBe(100);
    const mix=mixFor(m.finish());
    expect(mix.balance).toBe(balance);
    if(r<0)expect(mix.filter).toContain("0.5*c0-0.5*c1");
  }
  expect(()=>meter().write(samples(NaN,0))).toThrow();
  const short=meter();short.write(Buffer.alloc(383));expect(()=>short.finish()).toThrow();
});
