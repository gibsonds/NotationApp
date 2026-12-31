import {expect,test,type Page} from "@playwright/test";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";

const api="http://127.0.0.1:9999";
test.skip(process.env.NEXT_PUBLIC_API_BASE!==api||!process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID,
  "Use the synthetic authenticated Charts server");
test.use({hasTouch:true});
const host="https://notation-charts-rehearsals-fixture.s3.us-east-1.amazonaws.com";
const prefix=host+"/accounts/"+createHash("sha256").update("test-user").digest("hex")+"/";
const media=readFileSync("e2e/fixtures/listening-copy-silence.m4a");
const cors={"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,PUT,OPTIONS",
  "access-control-allow-headers":"*","access-control-expose-headers":"content-length,content-type"};
const marker="dddddddd-1111-4444-8000-222222222222";
type Body=Record<string,unknown>;
async function account(page:Page,respond:(id:string,body:Body)=>{json:unknown;status?:number}){
  await page.addInitScript(()=>{
    localStorage.setItem("notation-app-auth",JSON.stringify({access_token:"test-token",expires_at:Date.now()+3600000,claims:{sub:"test-user"}}));
    localStorage.setItem("notation-app-active-songbook","book-a");
  });
  await page.route(api+"/**",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    if(path==="/me")return route.fulfill({headers:cors,json:{sub:"test-user",memberships:[{songbookId:"book-a",name:"Personal",role:"owner"}]}});
    if(path.endsWith("/songs"))return route.fulfill({headers:cors,json:{songs:[]}});
    if(!path.startsWith("/rehearsals/"))return route.fulfill({headers:cors,json:{}});
    return route.fulfill({headers:cors,...respond(path.split("/")[2],req.postDataJSON())});
  });
}
async function openPanel(page:Page){
  await page.goto("/");
  await page.getByRole("button",{name:"Record rehearsal",exact:true}).tap();
  return page.getByRole("region",{name:"Rehearsal recorder",exact:true});
}

test("explicit new capture registers first and recovers an unacknowledged receipt without another PUT",async({page})=>{
  const calls:string[]=[],writes:string[]=[];
  let receiptCount=0;
  await page.addInitScript(base64=>{
    const track=Object.assign(new EventTarget(),{stop(){},getSettings:()=>({channelCount:2})});
    Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{
      getUserMedia:async()=>({getTracks:()=>[track],getAudioTracks:()=>[track]}),
    }});
    class Recorder{
      static isTypeSupported(){return true;}
      mimeType="audio/mp4";audioBitsPerSecond=160000;state="inactive";
      ondataavailable?:(event:{data:Blob})=>void;onstop?:()=>void;
      start(){this.state="recording";}
      stop(){
        this.state="inactive";
        this.ondataavailable?.({data:new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:"audio/mp4"})});
        this.onstop?.();
      }
    }
    Object.defineProperty(window,"MediaRecorder",{value:Recorder});
  },media.toString("base64"));
  await account(page,(id,body)=>{
    if(body.catalog)return {json:{reports:[],automaticReports:true}};
    if(body.prepareCapture){
      expect(body.bytes).toBe(media.length);expect(body.rehearsalId).not.toBe(id);
      expect(Number(body.eventsBytes)).toBeGreaterThan(0);
      calls.push("register");return {json:{prepared:true}};
    }
    if(body.reportReceipt){
      calls.push("receipt");receiptCount++;
      return receiptCount===1?{status:503,json:{}}:{json:{ready:true}};
    }
    expect(body.capture).toBe(true);
    calls.push((body.verifyOnly?"verify ":"")+body.kind);
    if(body.verifyOnly)return {json:{saved:true}};
    const name=body.kind==="audio"?"recording.m4a":"activity.json";
    return {json:{saved:false,url:prefix+"rehearsals/"+id+"/"+name,
      headers:{"content-type":body.mimeType,"if-none-match":"*","x-amz-meta-charts-capture":marker}}};
  });
  await page.route(host+"/**",async route=>{
    const req=route.request();
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    expect(req.method()).toBe("PUT");
    expect(req.headers()["x-amz-meta-charts-capture"]).toBe(marker);
    expect(req.headers()).not.toHaveProperty("authorization");
    expect(req.headers()).not.toHaveProperty("cookie");
    writes.push(new URL(req.url()).pathname.split("/").at(-1)!);
    return route.fulfill({status:writes.length===1?412:200,headers:cors});
  });
  const panel=await openPanel(page),opt=panel.getByRole("checkbox",{name:/Automatically back up/});
  await expect(opt).not.toBeChecked();
  await opt.check();
  await panel.getByRole("checkbox",{name:/Everyone agrees/}).check();
  await panel.getByRole("button",{name:/Start rehearsal/}).tap();
  await expect(page.getByText(/Browser reports stereo/)).toBeVisible();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).tap();
  await panel.getByRole("button",{name:"Mark this spot"}).tap();
  await panel.getByRole("button",{name:"Stop & save"}).tap();
  await expect(panel.getByRole("button",{name:"Sync report (no re-upload)"})).toBeEnabled();
  await expect(panel.getByText(/Audio and activity are backed up/)).toBeVisible();
  expect(calls).toEqual(["register","audio","verify audio","events","verify events","receipt"]);
  await page.reload();
  await expect.poll(()=>receiptCount).toBe(2);
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).tap();
  await expect(panel.getByText(/Original verified/)).toBeVisible();
  await expect(panel.getByRole("button",{name:"Export audio"})).toBeEnabled();
  expect(writes).toEqual(["recording.m4a","activity.json"]);
  expect(calls.slice(6)).toEqual(["receipt"]);
});

test("a late partial take joins one private draft, preserving edits and requiring approval for the exact selection",async({page})=>{
  const group="eeeeeeee-1111-4444-8000-222222222222";
  const ids=["aaaaaaaa-1111-4444-8000-222222222222","bbbbbbbb-1111-4444-8000-222222222222"];
  const start=Date.now()-5000000;
  const logs=ids.map((id,i)=>JSON.stringify({format:"charts-rehearsal-v1",session:{id},events:[
    {kind:"chart",elapsedMs:0,title:"Fixture chart "+(i+1)},
    {kind:"marker",elapsedMs:1500,sectionLabel:"Ending"},
    {kind:"chart",elapsedMs:5000,title:"Beyond actual audio"},
    {kind:"stop",elapsedMs:4853000},
  ].map((e,seq)=>({...e,sessionId:id,seq,wallTime:start+e.elapsedMs}))}));
  const created:Body[]=[];
  let count=1;
  await account(page,(id,body)=>{
    if(body.catalog)return {json:{automaticReports:true,reports:ids.slice(0,count).map((id,i)=>({
      id,rehearsalId:group,startedAt:start+i*1000,endedAt:start+4853000,bytes:media.length,mimeType:"audio/mp4",
      eventsBytes:Buffer.byteLength(logs[i]),processing:{status:"ready",balance:"centered",partial:true,bytes:media.length,activityMs:4853000,
        waveform:{bucketMs:1000,audioDurationMs:3000,peaks:[27,85,155]}},
    }))}};
    if(body.takeEvents)return {json:{eventsUrl:prefix+"rehearsals/"+id+"/activity.json"}};
    if(body.listeningCopy)return {json:{audioUrl:prefix+"listening/v1/"+id+"/recording.m4a"}};
    if(body.share==="status")return {json:{active:false}};
    if(body.share==="create"){created.push(body);return {json:{active:true,expiresAt:Date.now()+259200000,token:"A".repeat(43)}};}
    throw Error("Unexpected operation in listening preview");
  });
  await page.route(host+"/**",async route=>{
    const req=route.request();
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    expect(req.method()).toBe("GET");
    expect(req.headers()).not.toHaveProperty("authorization");
    if(req.url().endsWith("activity.json")){
      const body=logs[ids.findIndex(id=>req.url().includes(id))];
      return route.fulfill({headers:{...cors,"content-type":"application/json","content-length":String(Buffer.byteLength(body))},body});
    }
    expect(req.url()).toContain("/listening/v1/");
    return route.fulfill({headers:{...cors,"content-type":"audio/mp4","content-length":String(media.length)},body:media});
  });
  const panel=await openPanel(page),report=page.getByRole("dialog",{name:"Rehearsal report"});
  const draft=report.getByRole("region",{name:"Private listening draft"});
  const openReport=async()=>{
    await expect(panel.getByRole("button",{name:"Rehearsal report",exact:true})).toHaveCount(1);
    await panel.getByRole("button",{name:"Rehearsal report",exact:true}).tap();
    await expect(report.getByText(/Audio is 0:03.*80:53/)).toBeVisible();
    await draft.getByRole("button",{name:"Review listening draft"}).tap();
  };
  await openReport();
  const first=draft.getByLabel(/Take 1 timestamps/);
  await expect(first).toHaveValue("0:00 | Chart: Fixture chart 1\n0:01 | Pick: Ending");
  const edited="0:01 | Spoken: Try a softer ending";
  await first.fill(edited);
  await report.getByRole("button",{name:"Back to recordings"}).tap();
  count=2;
  await panel.getByRole("button",{name:"Close",exact:true}).tap();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).tap();
  await expect(panel.getByText(/2 takes/)).toBeVisible();
  await openReport();
  await expect(first).toHaveValue(edited);
  await expect(report.getByRole("button",{name:"Partial Take 1"})).toBeVisible();
  await expect(draft.getByLabel(/Take 2 timestamps/)).toHaveValue(/Fixture chart 2/);
  await draft.getByRole("button",{name:/Load listening copy/}).tap();
  await expect.poll(()=>draft.locator("audio").evaluate(el=>(el as HTMLAudioElement).duration)).toBeCloseTo(3,1);
  await first.fill("0:03 | Pick: Outside the audio");
  await draft.getByRole("button",{name:"Preview shared report"}).tap();
  await expect(draft.getByRole("alert")).toContainText("at or after");
  await first.fill(edited);
  await draft.getByRole("button",{name:"Preview shared report"}).tap();
  await expect(draft.getByText(/Spoken comments · Take 1/)).toBeVisible();
  expect(created).toHaveLength(0);
  const issue=draft.getByRole("button",{name:"Create expiring link"});
  await expect(issue).toBeDisabled();
  await draft.getByRole("checkbox",{name:/allowed to share these listening copies/}).check();
  await expect(issue).toBeEnabled();
  const second=draft.getByRole("checkbox",{name:/Take 2 ·/});
  await second.uncheck();
  await expect(issue).toHaveCount(0);
  await second.check();
  await draft.getByRole("button",{name:"Review listening draft"}).tap();
  await expect(first).toHaveValue(edited);
  await draft.getByRole("button",{name:"Preview shared report"}).tap();
  await expect(issue).toBeDisabled();
  await draft.getByRole("checkbox",{name:/allowed to share these listening copies/}).check();
  expect((await issue.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await report.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await issue.tap();
  await expect(draft.getByLabel("Expiring link")).toHaveValue(/#listen=A{43}/);
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({group,confirmed:true,takeIds:ids,days:3,listening:true,cues:[
    {take:0,kind:"spoken",label:"Try a softer ending",ms:1000},
    {take:1,kind:"chart",label:"Fixture chart 2",ms:0},{take:1,kind:"pick",label:"Ending",ms:1000}]});
  expect(JSON.stringify(created[0])).not.toMatch(/Beyond actual audio|owner|private|http:/);
});

test("processing failure keeps the original accessible and retries only the owned job",async({page})=>{
  const id="aaaaaaaa-1111-4444-8000-222222222222";
  let retries=0;
  const log=JSON.stringify({format:"charts-rehearsal-v1",session:{id},events:[]});
  await account(page,(key,body)=>{
    if(body.catalog)return {json:{automaticReports:true,reports:[{id,rehearsalId:marker,startedAt:1000,endedAt:4000,
      bytes:media.length,eventsBytes:log.length,mimeType:"audio/mp4",processing:{status:retries?"queued":"failed"}}]}};
    expect(key).toBe(id);
    if(body.takeEvents)return {json:{eventsUrl:prefix+"rehearsals/"+id+"/activity.json"}};
    expect(body).toEqual({retryProcessing:true});retries++;
    return {json:{accepted:true}};
  });
  await page.route(host+"/**",async route=>{
    expect(route.request().method()).toBe("GET");
    return route.fulfill({headers:{...cors,"content-type":"application/json","content-length":String(log.length)},body:log});
  });
  const panel=await openPanel(page);
  await expect(panel.getByText(/Listening copy failed/)).toBeVisible();
  await panel.getByRole("button",{name:"Rehearsal report",exact:true}).tap();
  const draft=page.getByRole("region",{name:"Private listening draft"});
  await expect(page.getByRole("button",{name:"Load private backup",exact:true})).toBeEnabled();
  await expect(draft.getByRole("button",{name:"Review listening draft"})).toHaveCount(0);
  await draft.getByRole("button",{name:"Retry processing without uploading"}).tap();
  await expect(draft.getByText(/Preparing a listening copy/)).toBeVisible();
  expect(retries).toBe(1);
});
