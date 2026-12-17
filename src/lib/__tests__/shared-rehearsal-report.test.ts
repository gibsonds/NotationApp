import {expect,it} from "vitest";
import {cueDisplay,shareWaveform} from "../shared-rehearsal-report";

it("separates curated events from anything not labeled as a chart or spoken event",()=>{
  expect(cueDisplay("Chart opened: Twig")).toEqual({kind:"chart",label:"Twig"});
  expect(cueDisplay("Spoken comment: try it busier")).toEqual({kind:"spoken",label:"try it busier"});
  expect(cueDisplay("Anywhere chart opened")).toEqual({kind:"chart",label:"Anywhere chart opened"});
  expect(cueDisplay("Twig chart opened briefly")).toEqual({kind:"chart",label:"Twig chart opened briefly"});
  expect(cueDisplay("Foggy Night chart reopened").kind).toBe("chart");
  expect(cueDisplay("Discussion: count the intro")).toEqual({kind:"spoken",label:"count the intro"});
  expect(cueDisplay("Listening pick: new tempo")).toEqual({kind:"pick",label:"new tempo"});
  expect(cueDisplay("Twig")).toEqual({kind:"pick",label:"Twig"});
  expect(cueDisplay("Twig rehearsal", "chart")).toEqual({kind:"chart",label:"Twig rehearsal"});
});
it("preserves real maxima and unknown gaps in at most 512 buckets",()=>{
  expect(shareWaveform({bucketMs:1000,peaks:[null,0,1,0.5]},4000)).toEqual({
    bucketMs:1000,peaks:[-1,0,255,128],audioDurationMs:4000,
  });
  const peakLevels=Array.from({length:3600},(_,i)=>i===700?1:null);
  const waveform=shareWaveform({bucketMs:1000,peaks:peakLevels},3500000)!;
  expect(waveform.peaks).toHaveLength(500);
  expect(waveform.peaks[Math.floor(700000/waveform.bucketMs)]).toBe(255);
  expect(waveform.peaks[0]).toBe(-1);
  expect(shareWaveform({bucketMs:1000,peaks:[null]},1000)).toBeUndefined();
});
