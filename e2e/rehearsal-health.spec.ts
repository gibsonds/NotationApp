import {expect,test} from "@playwright/test";

test("live recorder distinguishes channel imbalance, pause and stalled capture; saves partial take",async({page})=>{
  await page.clock.install();
  await page.addInitScript(()=>{
    const fixture={stall:false,stereo:true};
    Object.defineProperty(window,"captureFixture",{value:fixture});
    Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{
      getUserMedia:async()=>{
        const track=new EventTarget() as EventTarget&{stop:()=>void;getSettings:()=>{channelCount:number};muted:boolean};
        track.stop=()=>{};track.getSettings=()=>({channelCount:2});track.muted=false;
        return {getTracks:()=>[track],getAudioTracks:()=>[track]};
      },
    }});
    class Recorder {
      static isTypeSupported(){return true;}
      audioBitsPerSecond=160000;mimeType="audio/mp4";state="inactive";
      ondataavailable?:(event:{data:Blob})=>void;
      onstop?:()=>void;
      timer?:number;
      start(){this.state="recording";this.timer=window.setInterval(()=>{
        if(!fixture.stall&&this.state==="recording")this.ondataavailable?.({data:new Blob(["synthetic chunk"],{type:this.mimeType})});
      },5000);}
      pause(){this.state="paused";}
      resume(){this.state="recording";}
      stop(){this.state="inactive";window.clearInterval(this.timer);this.onstop?.();}
    }
    class MeterContext {
      state="running";
      index=0;
      createMediaStreamSource(){return {connect(){},disconnect(){}};}
      createChannelSplitter(){return {connect(){},disconnect(){}};}
      createAnalyser(){
        const index=this.index++;
        return {fftSize:2048,getFloatTimeDomainData(data:Float32Array){data[0]=index===2&&fixture.stereo?0:.1;}};
      }
      close(){this.state="closed";return Promise.resolve();}
      resume(){return Promise.resolve();}
    }
    Object.defineProperty(window,"MediaRecorder",{configurable:true,value:Recorder});
    Object.defineProperty(window,"AudioContext",{configurable:true,value:MeterContext});
  });
  await page.goto("/");
  await page.getByRole("button",{name:"Record rehearsal",exact:true}).click();
  const panel=page.getByRole("region",{name:"Rehearsal recorder"}),launcher=page.getByRole("button",{name:"Rehearsal recorder",exact:true});
  await panel.getByRole("checkbox",{name:/Everyone agrees/}).check();
  await panel.getByRole("button",{name:/Start rehearsal/}).click();
  // Informational microphone diagnostics stay in the panel, not over
  // the chart; actual capture and channel warnings remain visible.
  await expect(page.getByText(/Browser reports stereo \(2 channels\)/)).toHaveCount(0);
  await launcher.click();
  await expect(panel.getByText(/Browser reports stereo \(2 channels\)/)).toBeVisible();
  await panel.getByRole("button",{name:"Close",exact:true}).click();
  await page.clock.runFor(7000);
  await expect(page.getByRole("alert").filter({hasText:"Input channel 2"})).toBeVisible();
  await launcher.click();
  await panel.getByRole("button",{name:"Pause",exact:true}).click();
  await page.clock.fastForward(60000);
  await expect(panel.getByRole("button",{name:"Resume",exact:true})).toBeVisible();
  await expect(page.getByText("Audio capture stopped delivering chunks.")).toHaveCount(0);
  await page.evaluate(()=>{(window as unknown as {captureFixture:{stereo:boolean;stall:boolean}}).captureFixture.stereo=false;});
  await panel.getByRole("button",{name:"Resume",exact:true}).click();
  await panel.getByRole("button",{name:"Close",exact:true}).click();
  await page.clock.runFor(6000);
  await page.evaluate(()=>{(window as unknown as {captureFixture:{stall:boolean}}).captureFixture.stall=true;});
  await page.clock.runFor(21000);
  await expect(page.getByRole("alert").filter({hasText:"Waiting for audio chunks"})).toBeVisible();
  await page.clock.runFor(15000);
  await expect(panel.getByText("Partial or interrupted take")).toBeVisible();
  await expect(panel.getByText(/Partial take saved on this device/)).toBeVisible();
  await panel.getByRole("button",{name:"Close",exact:true}).click();
  await expect(page.getByRole("alert").filter({hasText:"Recording interrupted"})).toBeVisible();
});
