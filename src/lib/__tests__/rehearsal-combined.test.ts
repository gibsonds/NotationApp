import {describe,expect,it} from "vitest";
import {combinedReviewSchema,privateReviewAudioUrl} from "../rehearsal-combined";
const id="12345678-1234-1234-1234-123456789abc";
const root="https://notation-charts-rehearsals-test.s3.us-east-1.amazonaws.com";
const path="/accounts/"+ "a".repeat(64)+"/rehearsals/"+id+"/recording.m4a";
const base={id,format:"charts-combined-review-v1",title:"Two takes",durationMs:12000,joinMs:7000,startedAt:10000,endedAt:22000,bytes:1002,events:[],tempos:[],findings:[]};
describe("combined rehearsal report",()=>{
  it("accepts bounded timestamped text and excerpts",()=>{
    const findings=[{atMs:7000,category:"Excerpt",text:"Bridge",fromMs:7000,toMs:11000}];
    expect(combinedReviewSchema.parse({...base,findings}).findings[0].atMs).toBe(7000);
    expect(combinedReviewSchema.safeParse({...base,findings:[{...findings[0],toMs:12001}]}).success).toBe(false);
    expect(combinedReviewSchema.safeParse({...base,joinMs:12000}).success).toBe(false);
  });
  it("restricts playback to the exact report on the private archive host",()=>{
    expect(privateReviewAudioUrl(root+path+"?a=b",id).hostname).toBe(new URL(root).hostname);
    expect(()=>privateReviewAudioUrl("https://example.org"+path,id)).toThrow();
    expect(()=>privateReviewAudioUrl(root+path.replace(id,id.replace("12345678","22345678")),id)).toThrow();
  });
});
