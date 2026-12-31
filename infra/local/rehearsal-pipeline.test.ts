// Run with Node's test runner against an isolated DynamoDB Local. The normal
// CI suite doesn't need a JVM, FFmpeg, network credentials, or an AWS account.
import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {CreateTableCommand,DynamoDBClient} from "@aws-sdk/client-dynamodb";
import {GetCommand,UpdateCommand} from "@aws-sdk/lib-dynamodb";
import type {APIGatewayProxyEventV2,APIGatewayProxyStructuredResultV2,DynamoDBStreamEvent,ScheduledEvent} from "aws-lambda";
import {readFileSync} from "node:fs";

const endpoint=process.env.DDB_ENDPOINT;
if(!endpoint||!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint))throw Error("Set DDB_ENDPOINT to loopback DynamoDB Local.");
const table="Rehearsals-local-"+randomUUID(),jobs=table+"-jobs";
const origin="http://127.0.0.1:3001";
Object.assign(process.env,{TABLE_NAME:table,REHEARSAL_JOBS_TABLE:jobs,REHEARSAL_BUCKET:"notation-charts-rehearsals-fixture",
  NODE_ENV:"development",AUTH_STUB:"1",COOKIE_SESSIONS:"0",APP_ORIGINS:origin,AWS_REGION:"us-east-1",
  AWS_ACCESS_KEY_ID:"local",AWS_SECRET_ACCESS_KEY:"local",AWS_SESSION_TOKEN:"",AWS_EC2_METADATA_DISABLED:"true"});

async function setup(){
  const client=new DynamoDBClient({endpoint,region:"us-east-1",credentials:{accessKeyId:"local",secretAccessKey:"local"}});
  for(const name of [table,jobs]){
    await client.send(new CreateTableCommand({TableName:name,BillingMode:"PAY_PER_REQUEST",
      AttributeDefinitions:[{AttributeName:"pk",AttributeType:"S"},{AttributeName:"sk",AttributeType:"S"},
        ...(name===jobs?[{AttributeName:"queue",AttributeType:"S" as const},{AttributeName:"due",AttributeType:"N" as const}]:[])],
      KeySchema:[{AttributeName:"pk",KeyType:"HASH"},{AttributeName:"sk",KeyType:"RANGE"}],
      ...(name===jobs?{GlobalSecondaryIndexes:[{IndexName:"due-index",Projection:{ProjectionType:"KEYS_ONLY" as const},KeySchema:[
        {AttributeName:"queue",KeyType:"HASH" as const},{AttributeName:"due",KeyType:"RANGE" as const}]}]}:{})}));
  }
  client.destroy();
}

test("authenticated capture → atomic receipt → private listening draft",async t=>{
  await setup();
  const {handler}=await import("../lambda/handler-auth");
  const {handler:worker}=await import("../lambda/rehearsal-worker");
  const {recordingOwner,captureHeader}=await import("../lambda/rehearsal-backup");
  const {readJob,jobKey}=await import("../lambda/rehearsal-capture");
  const {ddb}=await import("../lambda/ddb");
  const owner=recordingOwner("alice");
  process.env.REHEARSAL_PROCESSING_OWNERS=owner;
  const media=readFileSync("e2e/fixtures/listening-copy-silence.m4a");
  const ffmpeg=process.env.REHEARSAL_FFMPEG!;
  assert(ffmpeg?.startsWith("/"),"Set REHEARSAL_FFMPEG to the absolute path of FFmpeg with fd support");
  const oneSided=execFileSync(ffmpeg,["-v","error","-f","lavfi","-i",
    "aevalsrc=0.25*sin(2*PI*320*t)|0:d=3:s=48000","-c:a","aac","-movflags","empty_moov+frag_keyframe","-f","mp4","pipe:1"]);
  const schedule=()=>worker({source:"aws.events","detail-type":"Scheduled Event"} as ScheduledEvent);
  const delivery=(key:string)=>worker({Records:[{eventName:"MODIFY",eventSource:"aws:dynamodb",
    dynamodb:{Keys:{pk:{S:owner},sk:{S:"v1#"+key}},NewImage:{phase:{S:"queued"}}}}]} as DynamoDBStreamEvent);
  const objects=new Map<string,{body:Buffer;headers:Record<string,string>}>();
  let crashAfterPut=false,putCount=0;
  let afterWrite:(()=>Promise<void>)|undefined;
  const host="notation-charts-rehearsals-fixture.s3.us-east-1.amazonaws.com";
  t.mock.method(globalThis,"fetch",async(input:string,init:RequestInit)=>{
    const url=new URL(input);
    assert.equal(url.hostname,host);assert.equal(init.redirect,"error");
    const headers=new Headers(init.headers);
    assert.match(headers.get("authorization")??"",/^AWS4-HMAC-SHA256 /);
    const entry=objects.get(url.pathname);
    if(init.method==="PUT"){
      assert(url.pathname.startsWith("/accounts/"+owner+"/listening/v1/"));
      assert.equal(headers.get("if-none-match"),"*");
      const chunks:Buffer[]=[];
      for await(const b of init.body as AsyncIterable<Buffer>)chunks.push(b);
      const body=Buffer.concat(chunks);
      const checksum=createHash("sha256").update(body).digest("base64");
      assert.equal(headers.get("x-amz-checksum-sha256"),checksum);
      assert.equal(headers.get("content-length"),String(body.length));
      putCount++;
      if(entry)return new Response(null,{status:412});
      objects.set(url.pathname,{body,headers:{"content-length":String(body.length),
        "content-type":"audio/mp4","x-amz-checksum-sha256":checksum}});
      if(crashAfterPut){crashAfterPut=false;throw Error("Simulated response loss");}
      if(afterWrite){await afterWrite();afterWrite=undefined;}
      return new Response(null,{status:200});
    }
    if(!entry)return new Response(null,{status:403});
    const range=headers.get("range")?.match(/^bytes=(\d+)-(\d+)$/);
    if(range)return new Response(new Uint8Array(entry.body.subarray(+range[1],+range[2]+1)),{status:206,headers:{
      ...entry.headers,"content-length":String(+range[2]-+range[1]+1),
      "content-range":"bytes "+range[1]+"-"+range[2]+"/"+entry.body.length}});
    return new Response(init.method==="HEAD"?null:new Uint8Array(entry.body),{headers:entry.headers});
  });
  const request=async(id:string,body:object,expected=200,sub="alice")=>{
    const res=await handler({version:"2.0",rawPath:"/rehearsals/"+id+"/backup",rawQueryString:"",isBase64Encoded:false,
      routeKey:"POST /rehearsals/{id}/backup",pathParameters:{id},requestContext:{
        accountId:"local",apiId:"api",domainName:"localhost",domainPrefix:"local",requestId:"test",routeKey:"local",
        stage:"test",time:"now",timeEpoch:Date.now(),http:{sourceIp:"127.0.0.1",method:"POST",path:"/",protocol:"HTTP/1.1",userAgent:"test"}},
      headers:{origin,"x-notation-request":"1",...(sub?{authorization:"Bearer stub:"+sub}:{})},
      body:JSON.stringify(body)} satisfies APIGatewayProxyEventV2) as APIGatewayProxyStructuredResultV2;
    assert.equal(res.statusCode,expected,"Unexpected response to "+Object.keys(body)[0]+": "+res.statusCode);
    return res.isBase64Encoded?Buffer.from(res.body!,"base64"):JSON.parse(res.body!);
  };
  const group=randomUUID();
  function fixture(id:string,audio=media,clock=4853000){
    const receipt={bytes:audio.length,mimeType:"audio/mp4",startedAt:1000,endedAt:1000+clock,rehearsalId:group};
    const log=Buffer.from(JSON.stringify({format:"charts-rehearsal-v1",session:{...receipt,id,chunks:1,autoBackup:true,
      automaticReport:true,state:"complete"},events:[
      {kind:"chart",sessionId:id,seq:0,elapsedMs:0,wallTime:1000,title:"Private chart"},
      {kind:"stop",sessionId:id,seq:1,elapsedMs:clock,wallTime:receipt.endedAt},
    ]}));
    const prepare={prepareCapture:true,...receipt,eventsBytes:log.length};
    const upload=async(kind:"audio"|"events",capture=true)=>{
      const body=kind==="audio"?audio:log;
      const grant={kind,bytes:body.length,mimeType:kind==="audio"?"audio/mp4":"application/json",...(capture?{capture:true}:{})};
      const result=await request(id,grant);
      const url=new URL(result.url);
      assert.equal(url.host,host);
      assert.equal(result.headers["if-none-match"],"*");
      assert.equal(url.searchParams.get("X-Amz-SignedHeaders")?.split(";").includes(captureHeader),capture);
      assert(!objects.has(url.pathname));
      objects.set(url.pathname,{body,headers:{...result.headers,"content-length":String(body.length)}});
      assert.deepEqual(await request(id,{...grant,verifyOnly:true}),{saved:true});
      return url.pathname;
    };
    return {id,prepare,receipt:{reportReceipt:true,...receipt},upload};
  }
  const original=fixture(randomUUID(),oneSided),{id,prepare,receipt}=original;
  await request(id,prepare,401,"");
  await request(id,prepare,403,"bob");
  await request(id,{...prepare,owner:"bob"},400);
  await request(id,{...prepare,rehearsalId:id},400);
  await request(id,prepare);
  await request(id,prepare);
  await request(id,{kind:"audio",bytes:oneSided.length,mimeType:"audio/mp4"},409);
  await request(id,{...prepare,bytes:prepare.bytes+1},409);
  await request(id,receipt,409);
  const sourcePath=await original.upload("audio");
  await delivery(id);
  assert.equal(putCount,0);
  await request(id,receipt,409);
  assert.deepEqual((await request("catalog",{catalog:true})).reports,[]);
  const logPath=await original.upload("events");
  process.env.REHEARSAL_PROCESSING_OWNERS="";
  await request(id,receipt,409);
  assert.deepEqual((await request("catalog",{catalog:true})).reports,[]);
  process.env.REHEARSAL_PROCESSING_OWNERS=owner;
  const entry=objects.get(logPath)!;
  const tag=entry.headers[captureHeader];
  entry.headers[captureHeader]=randomUUID();
  await request(id,receipt,409);entry.headers[captureHeader]=tag;
  const validLog=entry.body;
  entry.body=Buffer.from(validLog.toString().replace(id,randomUUID()));
  await request(id,receipt,409);entry.body=validLog;
  assert.equal((await readJob(owner,id))?.phase,"waiting");
  assert.deepEqual((await request("catalog",{catalog:true})).reports,[]);
  await Promise.all([request(id,receipt),request(id,receipt)]);
  await request(id,receipt);
  await request(id,{...receipt,startedAt:1001},409);
  assert.equal((await readJob(owner,id))?.phase,"queued");
  const catalog=await request("catalog",{catalog:true});
  assert.equal(catalog.reports.length,1);
  assert.deepEqual(catalog.reports[0].processing,{status:"queued"});
  assert.equal(catalog.automaticReports,true);
  assert.deepEqual(await request("catalog",{catalog:true},200,"bob"),{reports:[]});
  const job=await ddb.send(new GetCommand({TableName:jobs,Key:jobKey(owner,id)}));
  assert.doesNotMatch(JSON.stringify(job.Item),/Private chart|alice|https:|token|email/i);
  const legacy=fixture(randomUUID());
  await legacy.upload("events",false);await legacy.upload("audio",false);
  await request(legacy.id,legacy.prepare,409); // existing manual objects, no receipt
  await request(legacy.id,legacy.receipt);await request(legacy.id,legacy.prepare,409);
  assert.equal(await readJob(owner,legacy.id),undefined);
  assert.equal(objects.size,4);
  const expire=async(key:string)=>ddb.send(new UpdateCommand({TableName:jobs,Key:jobKey(owner,key),
    UpdateExpression:"SET due = :now",ExpressionAttributeValues:{":now":Date.now()-1}}));
  const status=async(key:string)=>(await request("catalog",{catalog:true})).reports.find((r:{id:string})=>r.id===key)?.processing;
  crashAfterPut=true;
  await Promise.all([delivery(id),delivery(id)]);
  assert.equal(putCount,1);
  assert.equal((await readJob(owner,id))?.phase,"queued");
  await delivery(id); // Retry deadline has not elapsed.
  assert.equal(putCount,1);
  const copyPath="/accounts/"+owner+"/listening/v1/"+id+"/recording.m4a";
  const stored=objects.get(copyPath)!;
  const checksum=stored.headers["x-amz-checksum-sha256"];
  stored.headers["x-amz-checksum-sha256"]="different"; // a 412 alone is not proof
  await expire(id);await schedule();
  assert.equal(putCount,2);
  assert.equal((await status(id)).status,"queued");
  await request(id,{listeningCopy:true},404);
  stored.headers["x-amz-checksum-sha256"]=checksum;
  await expire(id);
  await schedule(); // No stream redelivery.
  assert.equal((await readJob(owner,id))?.phase,"ready");
  assert.equal(putCount,3);
  const processed=await status(id);
  assert.equal(processed.partial,true);
  assert.equal(processed.balance,"centered");
  assert.equal(processed.activityMs,4853000);
  assert(Math.abs(processed.waveform.audioDurationMs-3000)<80);
  assert(processed.waveform.peaks.length>0&&processed.waveform.peaks.length<=512);
  assert.equal(objects.size,5);
  const copy=objects.get(copyPath)!.body;
  const decoded=execFileSync(ffmpeg,["-v","error","-i","pipe:0","-map","0:a:0","-f","s16le","pipe:1"],{input:copy});
  let l=0,r=0;
  for(let i=0;i<decoded.length;i+=4){l+=decoded.readInt16LE(i)**2;r+=decoded.readInt16LE(i+2)**2;}
  assert(l>0&&Math.abs(l-r)/l<0.01);
  t.diagnostic("3 s one-sided AAC → "+processed.waveform.audioDurationMs+" ms, L/R energy ratio "+(l/r).toFixed(4)+", "+processed.waveform.peaks.length+" bins");
  assert.deepEqual(objects.get(sourcePath)!.body,oneSided);
  assert.deepEqual(objects.get(logPath)!.body,validLog);
  await delivery(id);await delivery(legacy.id);await request(id,receipt);await request(id,{retryProcessing:true});
  assert.equal(putCount,3);
  assert.deepEqual(await status(id),processed);
  await request(id,{listeningCopy:true},404,"bob");
  assert.equal(new URL((await request(id,{listeningCopy:true})).audioUrl).pathname,copyPath);

  // Second take: browser dies after both verified PUTs, before its receipt.
  const late=fixture(randomUUID());
  await request(late.id,late.prepare);
  const nonce=(await readJob(owner,late.id))!.registration;
  await late.upload("events");
  await ddb.send(new UpdateCommand({TableName:jobs,Key:jobKey(owner,late.id),
    UpdateExpression:"SET due = :past, created = :old",ExpressionAttributeValues:{":past":Date.now()-1,":old":Date.now()-8*86400000}}));
  await schedule();
  const parked=await readJob(owner,late.id);
  assert.equal(parked?.phase,"waiting");assert.equal(parked.due,undefined);
  await request(late.id,late.prepare);
  const resumed=await readJob(owner,late.id);
  assert.equal(resumed?.registration,nonce);assert(resumed?.due);
  await late.upload("audio");
  assert.equal(await status(late.id),undefined);
  await expire(late.id);await schedule();
  assert.equal((await status(late.id)).balance,"silent");
  await request(late.id,late.receipt);
  assert.equal(putCount,4);
  assert.deepEqual(await status(id),processed);

  // A separate listening grant can neither replace nor revoke a source
  // grant. Playback is always through the existing bounded capability path.
  const share={share:"create",group,title:"Synthetic report",days:3,takeIds:[id],confirmed:true,cues:[]};
  const sourceLink=await request("share-owner",share);
  const draft={...share,listening:true,takeIds:[id,late.id]};
  await request("share-owner",{...draft,confirmed:false},400);
  await request("share-owner",{...draft,cues:[{take:1,ms:3000,label:"Too late"}]},400);
  await request("share-owner",{...draft,waveforms:[]},400);
  await request("share-owner",{...draft,takeIds:[legacy.id]},409);
  await request("share-owner",draft,404,"bob");
  const {token}=await request("share-owner",{...draft,cues:[{take:0,ms:1000,kind:"spoken",label:"Listen here"}]});
  const view=await request("shared-listen",{share:"open",token},200,"");
  assert.equal(view.takes.length,2);
  assert.equal(view.takes[0].partial,true);
  assert.equal(view.takes[0].bytes,copy.length);
  assert.deepEqual(view.takes[0].waveform,processed.waveform);
  assert.doesNotMatch(JSON.stringify(view),/Private chart|alice|token|activity|accounts|https:|registration|rehearsalId/);
  const range={share:"audio",token,take:0,start:0,end:59};
  assert.deepEqual(await request("shared-listen",range,206,""),copy.subarray(0,60));
  await request("share-owner",{share:"revoke",listening:true,group},200,"bob");
  await request("shared-listen",range,206,"");
  await request("share-owner",{share:"revoke",listening:true,group});
  await request("shared-listen",range,404,"");
  assert.deepEqual(await request("shared-listen",{...range,token:sourceLink.token},206,""),oneSided.subarray(0,60));

  // Supersede a worker between S3 write and result commit. The previous
  // lease can neither publish the draft nor reset the new claim's deadline.
  const raced=fixture(randomUUID(),oneSided,3000);
  await request(raced.id,raced.prepare);await raced.upload("audio");await raced.upload("events");
  await request(raced.id,raced.receipt);
  afterWrite=async()=>{
    await ddb.send(new UpdateCommand({TableName:jobs,Key:jobKey(owner,raced.id),
      UpdateExpression:"SET #lease = :value",ExpressionAttributeNames:{"#lease":"lease"},
      ExpressionAttributeValues:{":value":"replacement"}}));
  };
  await delivery(raced.id);
  assert.equal((await readJob(owner,raced.id))?.lease,"replacement");
  assert.deepEqual(await status(raced.id),{status:"queued"});
  await expire(raced.id);await schedule();
  assert.equal((await status(raced.id)).partial,false);
  assert.equal(putCount,6);

  // Stale worker after a hard timeout. Recover the lease, bound poison-file
  // attempts, and let only the owner retry without sending the media again.
  const broken=fixture(randomUUID(),Buffer.from("bad audio"));
  await request(broken.id,broken.prepare);await broken.upload("events");await broken.upload("audio");
  await request(broken.id,broken.receipt);
  await ddb.send(new UpdateCommand({TableName:jobs,Key:jobKey(owner,broken.id),
    UpdateExpression:"SET phase = :running, #lease = :stale, attempts = :attempt, due = :past",
    ExpressionAttributeNames:{"#lease":"lease"},ExpressionAttributeValues:{
      ":running":"running",":stale":"expired",":attempt":1,":past":Date.now()-1}}));
  await schedule();
  assert.equal((await readJob(owner,broken.id))?.attempts,2);
  await expire(broken.id);await schedule();
  assert.deepEqual(await status(broken.id),{status:"failed"});
  await request(broken.id,{retryProcessing:true},404,"bob");
  await Promise.all([request(broken.id,{retryProcessing:true}),request(broken.id,{retryProcessing:true})]);
  await request(broken.id,{retryProcessing:true});
  assert.deepEqual(await status(broken.id),{status:"queued"});
  assert.equal((await readJob(owner,broken.id))?.attempts,0);
  assert.equal(putCount,6);
  t.diagnostic("Verified receipt race, pre-receipt exit, missed delivery, parked recovery, checksum conflict, stale lease, terminal failure, owner retry and independent grants");
});
