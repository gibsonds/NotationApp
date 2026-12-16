import {expect,it} from "vitest";
import {createRehearsalPeaks,MAX_WAVEFORM_BUCKETS} from "../rehearsal-peaks";

it("preserves measured maxima and distinguishes an unmeasured gap from silence",()=>{
  const meter=createRehearsalPeaks();
  meter.note(10,0);
  meter.note(2200,0.25);
  meter.note(2800,0.8);
  meter.note(2900,0.1);
  expect(meter.snapshot()).toEqual({bucketMs:1000,peaks:[0,null,0.8]});
  meter.note(Infinity,0.5);
  meter.note(-1,0.5);
  meter.note(4300,NaN);
  expect(meter.snapshot()?.peaks).toHaveLength(3);
});

it("bounds storage through long takes without shifting peak positions",()=>{
  const meter=createRehearsalPeaks();
  meter.note(1000,0);
  meter.note(6000,0.8);
  meter.note(8000,0.4);
  meter.note(8*3_600_000+15000,1);
  const summary=meter.snapshot()!;
  expect(summary.peaks.length).toBeLessThanOrEqual(MAX_WAVEFORM_BUCKETS);
  expect(summary.bucketMs).toBeGreaterThan(1000);
  expect(summary.peaks[Math.floor(6000/summary.bucketMs)]).toBe(0.8);
  expect(summary.peaks[Math.floor((8*3_600_000+15000)/summary.bucketMs)]).toBe(1);
  expect(summary.peaks[100]).toBeNull();
});
