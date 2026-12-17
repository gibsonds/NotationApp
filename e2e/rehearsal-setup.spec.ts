import {expect,test} from "@playwright/test";

test("records without a chart and saves an optional planned set and exact input selection",async({page})=>{
  await page.addInitScript(()=>{
    const score={id:"source",title:"Fixture Rehearsal Setlist",composer:"",measures:4,staves:[],
      sections:[{id:"s",label:"Set 1",lines:[{chords:"",lyrics:"1. Second song"},{chords:"",lyrics:"2. First song, not linked"}]}]};
    localStorage.setItem("notation-app-songs",JSON.stringify([{id:"source",title:score.title,score,savedAt:1}]));
    const state={requests:[] as MediaStreamConstraints[],stops:0,unplugged:true};
    Object.defineProperty(window,"rehearsalFixture",{value:state});
    Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{
      getSupportedConstraints:()=>({deviceId:true}),
      enumerateDevices:async()=>[{kind:"audioinput",deviceId:"specific",label:"Fixture USB microphone"}],
      getUserMedia:async(options:MediaStreamConstraints)=>{
        state.requests.push(options);
        if(options.audio!==true&&state.unplugged)throw new DOMException("Missing input","NotFoundError");
        const track=new EventTarget() as EventTarget&{stop:()=>void;getSettings:()=>{deviceId:string}};
        track.stop=()=>{state.stops++;};track.getSettings=()=>({deviceId:"specific"});
        return {getTracks:()=>[track],getAudioTracks:()=>[track]};
      },
    }});
    class Recorder {
      static isTypeSupported(){return true;}
      audioBitsPerSecond=160000;mimeType="audio/mp4";state="inactive";
      ondataavailable?:(event:{data:Blob})=>void;
      onstop?:()=>void;
      start(){this.state="recording";}
      stop(){
        this.state="inactive";
        this.ondataavailable?.({data:new Blob(["synthetic fixture"],{type:this.mimeType})});
        this.onstop?.();
      }
    }
    Object.defineProperty(window,"MediaRecorder",{configurable:true,value:Recorder});
  });
  await page.goto("/");
  await expect(page.getByText("No score yet")).toBeVisible();
  await page.getByRole("button",{name:"Record rehearsal",exact:true}).click();
  const panel=page.getByRole("region",{name:"Rehearsal recorder"});
  const count=()=>page.evaluate(()=> (window as unknown as {rehearsalFixture:{requests:unknown[]}}).rehearsalFixture.requests.length);
  expect(await count()).toBe(0);
  await expect(panel.getByRole("checkbox",{name:/Record chart activity/})).not.toBeChecked();
  await panel.getByRole("combobox",{name:/Planned setlist/}).selectOption({label:"Fixture Rehearsal Setlist (2 songs)"});
  await panel.getByRole("button",{name:"Choose microphone",exact:true}).click();
  await panel.getByRole("combobox",{name:"Microphone",exact:true}).selectOption("specific");
  expect(await page.evaluate(()=> (window as unknown as {rehearsalFixture:{stops:number}}).rehearsalFixture.stops)).toBe(1);
  await panel.getByRole("checkbox",{name:/Everyone agrees/}).check();
  const start=panel.getByRole("button",{name:/Start rehearsal/});
  await start.click();
  await expect(panel.getByRole("alert")).toContainText("The selected microphone is unavailable");
  expect(await count()).toBe(2);
  await expect(panel.getByRole("combobox",{name:"Microphone",exact:true})).toHaveValue("specific");
  await page.evaluate(()=>{(window as unknown as {rehearsalFixture:{unplugged:boolean}}).rehearsalFixture.unplugged=false;});
  await start.click();
  await page.getByRole("button",{name:"Rehearsal recorder",exact:true}).click();
  await panel.getByRole("button",{name:"Stop & save",exact:true}).click();
  await panel.getByRole("button",{name:"Rehearsal report",exact:true}).click();
  const plan=page.getByRole("region",{name:"Planned setlist",exact:true});
  await expect(plan).toContainText("not a list of songs that were played");
  expect(await plan.getByRole("listitem").allTextContents()).toEqual(["Second song","First song, not linked"]);
  const requests=await page.evaluate(()=> (window as unknown as {rehearsalFixture:{requests:MediaStreamConstraints[]}}).rehearsalFixture.requests);
  expect(requests).toHaveLength(3);
  for(const request of requests.slice(1))expect(request.audio).toMatchObject({deviceId:{exact:"specific"}});
});
