import { expect,it } from "vitest";
import {estimatePulse,rehearsalTimeline} from "../rehearsal-review";
const chart=(seq:number,elapsedMs:number,title:string,chartId:string)=>({kind:"chart" as const,seq,elapsedMs,title,chartId});
it("reconstructs the iPad navigation pattern without counting the setlist or double-counting duplicate transitions",()=>{
  const result=rehearsalTimeline([
    chart(0,0,"Sample Rehearsal Setlist","set"), chart(1,2652,"One","old1"), chart(2,2654,"One","one"),
    chart(3,100172,"Two","old2"),chart(4,100174,"Two","two"),chart(5,129791,"One","one"),
    chart(6,132077,"Two","old2"),chart(7,132078,"Two","two"),
    {kind:"marker",elapsedMs:200000,seq:8,title:"Two",chartId:"two"},
    chart(9,213314,"Three","old3"),chart(10,213316,"Three","three"),
    chart(11,279000,"Too late","tail"),
  ],278182);
  expect(result.songs.map(s=>[s.title,s.ms,s.spans.length])).toEqual([
    ["One",99806,2],["Two",110856,2],["Three",64868,1],
  ]);
  expect(result.markers.map(m=>m.elapsedMs)).toEqual([200000]);
  expect(result.songs[0].spans[0].chartId).toBe("one");
});
it("offers pulse candidates for reproducible beats and refuses silence",()=>{
  const rate=11025,audio=new Float32Array(rate*18);
  expect(estimatePulse(audio,rate,0,18)).toBeNull();
  for(let beat=0;beat<18;beat+=.6)for(let j=0;j<180 && Math.round(beat*rate)+j<audio.length;j++)
    audio[Math.round(beat*rate)+j]=Math.sin(j*.7)*(1-j/180)*.4;
  const p=estimatePulse(audio,rate,0,18);
  expect([p?.bpm,p?.alternate]).toContain(100);
  expect(estimatePulse(audio,rate,4,8)).toBeNull();
});
