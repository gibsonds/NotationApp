import {expect,test} from "@playwright/test";
import {readFileSync} from "node:fs";

test.skip(!process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID,"Run with synthetic OAuth environment variables");

for(const variant of [
  {name:"short silence",file:"listening-copy-silence.m4a",seconds:3},
  {name:"segmented levels",file:"listening-copy-levels.m4a",seconds:65},
])test("publishes an owner-selected M4A and updates an active waveform without original writes: "+variant.name,async({page,browserName})=>{
  test.setTimeout(120000);
  const source="ef94b924-76fb-4ce9-acdb-1a2edd34cb99";
  const owner="test-user",host="https://notation-charts-rehearsals-fixture.s3.us-east-1.amazonaws.com";
  const prefix=host+"/accounts/"+"a".repeat(64)+"/rehearsals/";
  const fixture=readFileSync("e2e/fixtures/"+variant.file); // synthesized silence/isolated test tones
  const startedAt=Date.now()-10000;
  const log=JSON.stringify({format:"charts-rehearsal-v1",session:{id:source,waveformPeaks:{bucketMs:1000,peaks:[0.2,0.3,0.1]}},
    events:[{sessionId:source,seq:0,elapsedMs:0,wallTime:startedAt,kind:"chart",title:"Private fixture"}]});
  const writes:{id:string;kind:string;body:Buffer|null}[]=[],reqs:{path:string;body:Record<string,unknown>}[]=[];
  const cors={"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,PUT,OPTIONS","access-control-allow-headers":"*","access-control-expose-headers":"content-length,content-type"};
  await page.addInitScript(()=>{
    localStorage.setItem("notation-app-auth",JSON.stringify({access_token:"test-token",expires_at:Date.now()+3600000,claims:{sub:"test-user"}}));
    localStorage.setItem("notation-app-active-songbook","book-a");
  });
  await page.route(host+"/**",async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    const [,id,file]=url.pathname.match(/\/rehearsals\/([^/]+)\/([^/]+)$/)??[];
    if(req.method()==="PUT"){
      writes.push({id,kind:file,body:req.postDataBuffer()});
      expect(req.headers()).not.toHaveProperty("authorization");
      expect(req.headers()).not.toHaveProperty("cookie");
      return route.fulfill({status:200,headers:cors});
    }
    if(id===source&&file==="activity.json")return route.fulfill({body:log,headers:{...cors,"content-type":"application/json","content-length":String(Buffer.byteLength(log))}});
    if(id===source&&file==="recording.m4a")return route.fulfill({body:fixture,headers:{...cors,"content-type":"audio/mp4","content-length":String(fixture.length)}});
    return route.fulfill({status:404,headers:cors});
  });
  await page.route("http://127.0.0.1:9999/**",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
    const respond=(json:unknown,status=200)=>route.fulfill({status,headers:cors,json});
    if(path==="/me")return respond({sub:owner,memberships:[{songbookId:"book-a",name:"Personal",role:"owner"}]});
    if(path.endsWith("/songs"))return respond({songs:[]});
    if(!path.startsWith("/rehearsals/"))return respond({},404);
    const body=req.postDataJSON() as Record<string,unknown>;reqs.push({path,body});
    if(body.catalog)return respond({reports:[{id:source,rehearsalId:source,startedAt,endedAt:startedAt+variant.seconds*1000,bytes:fixture.length,mimeType:"audio/mp4",eventsBytes:Buffer.byteLength(log)}]});
    if(body.takeEvents)return respond({eventsUrl:prefix+source+"/activity.json"});
    if(body.takeAudio)return respond({audioUrl:prefix+source+"/recording.m4a"});
    if(body.share==="status")return respond({active:true,expiresAt:startedAt+3*86400000});
    if(body.share==="waveform")return respond({active:true,waveformUpdated:true,expiresAt:startedAt+3*86400000});
    if(body.share==="create")return respond({active:true,token:"A".repeat(43),expiresAt:Date.now()+3*86400000});
    if(body.share==="revoke")return respond({active:false});
    const id=path.split("/")[2];
    if(body.reportReceipt)return respond({ready:true});
    if(body.verifyOnly)return respond({saved:true});
    if(body.kind==="audio"||body.kind==="events")return respond({saved:false,url:prefix+id+"/"+(body.kind==="audio"?"recording.m4a":"activity.json"),headers:{"content-type":body.mimeType,"if-none-match":"*"}});
    return respond({},404);
  });
  await page.goto("/");
  await page.getByRole("button",{name:"Record rehearsal",exact:true}).click();
  const panel=page.getByRole("region",{name:"Rehearsal recorder",exact:true});
  await expect(panel.getByText(/Synced report/)).toBeVisible();
  await panel.getByRole("button",{name:"Rehearsal report",exact:true}).click();
  const report=page.getByRole("dialog",{name:"Rehearsal report"});
  await report.getByRole("button",{name:"Load private backup",exact:true}).click();
  await expect.poll(()=>report.locator("audio").evaluate(el=>(el as HTMLAudioElement).duration)).toBeCloseTo(variant.seconds,1);
  await report.getByRole("button",{name:"Share rehearsal",exact:true}).click();
  await report.getByRole("button",{name:"Measure waveform",exact:true}).click();
  await expect(report.getByText(/Measured (0:0[23]|1:0[45]) of the selected take[.]/)).toBeVisible({timeout:45000});
  await report.getByRole("checkbox",{name:/Include these measured levels/}).check();
  await report.getByRole("button",{name:"Update existing waveform"}).click();
  await expect(report.getByText(/Waveform updated on your existing link/)).toBeVisible();
  expect(writes).toHaveLength(0);
  const update=reqs.find(r=>r.body.share==="waveform");
  expect(update?.body).toMatchObject({group:source,takeId:source,bytes:fixture.length,mimeType:"audio/mp4",confirmed:true});
  expect(Math.abs((update!.body.waveform as {audioDurationMs:number}).audioDurationMs-variant.seconds*1000)).toBeLessThan(100);
  const actual=(update!.body.waveform as {peaks:number[];bucketMs:number}).peaks;
  const bucketMs=(update!.body.waveform as {bucketMs:number}).bucketMs;
  expect(actual.length).toBeLessThanOrEqual(512);
  if(variant.seconds===3)expect(actual.every(p=>p===0)).toBe(true);
  else {
    const peak=(seconds:number)=>actual[Math.floor(seconds*1000/bucketMs)];
    expect(peak(5)).toBeLessThan(5);
    expect(peak(30)).toBeGreaterThan(10);
    expect(peak(50)).toBeGreaterThan(peak(30)*3);
    expect(peak(62)).toBeLessThan(5);
  }
  const copy=report.getByRole("region",{name:"Share processed listening copy"});
  await copy.getByRole("button",{name:"Share a processed listening copy",exact:true}).click();
  await copy.getByLabel("Listening copy M4A").setInputFiles({name:"balanced.m4a",mimeType:"audio/mp4",buffer:fixture});
  await expect(copy.getByText(/balanced.m4a · /)).toBeVisible({timeout:45000});
  await copy.getByLabel("Listening copy title").fill("Fixture centered review");
  await copy.getByLabel(/Listening copy timestamps/).fill("1 | "+(variant.seconds===3?"0:04":"1:06")+" | Pick: Out of bounds");
  await copy.getByRole("button",{name:"Preview listening-copy report"}).click();
  await expect(copy.getByRole("alert")).toContainText("at or after");
  expect(writes).toHaveLength(0);
  await copy.getByLabel(/Listening copy timestamps/).fill("1 | 0:00 | Chart: opening\n1 | 0:02 | Spoken: fixture comment");
  await expect(copy.getByRole("checkbox",{name:/Include the measured waveform/})).toBeChecked();
  await copy.getByRole("button",{name:"Preview listening-copy report"}).click();
  await expect(copy.getByText(/Spoken comments · 0:02 · fixture comment/)).toBeVisible();
  await expect(copy.getByRole("button",{name:"Create listening-copy link"})).toBeDisabled();
  expect(writes).toHaveLength(0);
  await copy.getByRole("checkbox",{name:/allowed to share this listening copy/}).check();
  await copy.getByRole("button",{name:"Create listening-copy link"}).click();
  await expect(copy.getByLabel("Listening-copy expiring link")).toHaveValue(/shared-rehearsal\/#listen=A{43}/);
  expect(writes).toHaveLength(2);
  const [recording,activity]=writes;
  expect(recording.id).not.toBe(source);
  expect(recording.kind).toBe("recording.m4a");
  // WebKit routing does not expose Blob PUT request bodies to Playwright.
  // Chromium and the mocked unit-level Request assertions check the bytes.
  if(browserName==="chromium")expect(recording.body).toEqual(fixture);
  expect(activity.id).toBe(recording.id);
  expect(activity.kind).toBe("activity.json");
  if(browserName==="chromium"){
    const archive=JSON.parse(activity.body!.toString());
    expect(archive.events).toEqual([]);
    expect(JSON.stringify(archive)).not.toContain("Private fixture");
  }
  const receipt=reqs.find(r=>r.body.reportReceipt);
  expect(receipt?.body).toMatchObject({bytes:fixture.length,mimeType:"audio/mp4",rehearsalId:recording.id});
  const share=reqs.find(r=>r.body.share==="create");
  expect(share?.body).toMatchObject({group:recording.id,takeIds:[recording.id],title:"Fixture centered review",days:3,cues:[
    {take:0,ms:0,kind:"chart",label:"opening"},{take:0,ms:2000,kind:"spoken",label:"fixture comment"}],waveforms:[{take:0,...(update!.body.waveform as object)}]});
  expect(reqs.filter(r=>r.body.verifyOnly)).toHaveLength(2);
  expect(reqs.find(r=>r.body.kind==="audio"&&r.body.verifyOnly)?.body.bytes).toBe(fixture.length);
  await copy.getByRole("button",{name:"Revoke listening-copy link"}).click();
  await expect(copy.getByRole("status")).toContainText("revoked");
  expect(reqs.find(r=>r.body.share==="revoke")?.body.group).toBe(recording.id);
});
