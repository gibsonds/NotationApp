import { confirmedPlays, confirmedSongs } from "../rehearsal-review";

import { describe,expect,it } from "vitest";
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

it("only uses section hints from the same chart, book, and active range",async()=>{
  const {rehearsalSectionAt}=await import("../rehearsal-review");
  const span={title:"One",chartId:"chart",bookId:"book",startMs:1000,endMs:30000};
  const cue=(seq:number,elapsedMs:number,sectionId:string,bookId="book")=>({kind:"scroll" as const,seq,elapsedMs,sectionId,chartId:"chart",bookId});
  const log=[cue(1,500,"earlier-visit"),cue(2,4000,"intro"),cue(3,7000,"other-book","another"),cue(4,9000,"chorus")];
  expect(rehearsalSectionAt(log,span,1500)).toBeUndefined();
  expect(rehearsalSectionAt(log,span,8000)?.sectionId).toBe("intro");
  expect(rehearsalSectionAt(log,span,9500)?.sectionId).toBe("chorus");
  expect(rehearsalSectionAt(log,span,30000)).toBeUndefined();
});

describe("confirmed playing",()=>{
  it("never treats chart opens as playing and counts overlapping ranges once",()=>{
    const candidates = [{title:"First",startMs:1000,endMs:6000},
      {title:" first ",startMs:4000,endMs:9000},{title:"Second",startMs:2000,endMs:3000},
      {title:"Phantom",startMs:0,endMs:30001},{title:"Reversed",startMs:9,endMs:8},
      {kind:"chart",title:"Never played",elapsedMs:100}];
    const songs=confirmedSongs(confirmedPlays(candidates,30000));
    expect(songs.map(s=>[s.title,s.ms])).toEqual([["First",8000],["Second",1000]]);
    expect(confirmedPlays(candidates,0)).toEqual([]);
  });
});

it("does not assign outside-chart recording time to the chart left open on screen",()=>{
  const timeline=rehearsalTimeline([
    chart(0,0,"Visible song","shown"),
    {kind:"outside-chart",seq:1,elapsedMs:2000},
    chart(2,2010,"Stray background chart","stray"),
    {kind:"marker",seq:3,elapsedMs:2500},
    {kind:"back-in-charts",seq:4,elapsedMs:5000},
    chart(5,5000,"Visible song","shown"),
    {kind:"outside-chart",seq:6,elapsedMs:7000},
  ],9000);
  expect(timeline.outsideCharts).toEqual([{startMs:2000,endMs:5000},{startMs:7000,endMs:9000}]);
  expect(timeline.songs.map(s=>[s.title,s.ms])).toEqual([["Visible song",4000]]);
  expect(timeline.spans.map(s=>s.startMs)).toEqual([0,5000]);
  expect(timeline.markers).toEqual([{kind:"marker",seq:3,elapsedMs:2500}]);
});
