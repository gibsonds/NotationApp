import {act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import RehearsalReview from "../RehearsalReview";

const cloud=vi.hoisted(()=>({load:vi.fn()}));
vi.mock("@/lib/rehearsal-cloud",()=>({loadTakeAudio:cloud.load}));
vi.mock("@/lib/rehearsal-recording",()=>({
  readAudio:async()=>new Blob(["local audio"],{type:"audio/mp4"}),
  readEventLog:async()=>new Blob(['{"events":[]}'],{type:"application/json"}),
}));
vi.mock("../RehearsalHistory",()=>({default:()=>null}));
vi.mock("../RehearsalWaveform",()=>({default:()=>null}));

let host:HTMLDivElement,root:ReturnType<typeof createRoot>;
const session={id:"take",owner:"account:owner",state:"complete" as const,cloud:"saved" as const,mimeType:"audio/mp4",bitrate:160000,bytes:1000,chunks:1,startedAt:1,endedAt:1001,autoBackup:false};
const buttons=(phrase:string)=>[...host.querySelectorAll("button")].find(el=>el.textContent===phrase);
const backup=new Blob(["private take"],{type:"audio/mp4"});
beforeEach(()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  cloud.load.mockReset().mockResolvedValue(backup);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it("only enables explicit cleanup after the S3 player has actually played audio",async()=>{
  const remove=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("confirm",()=>true);
  await act(async()=>root.render(<RehearsalReview session={session} initialMs={0} onRemoveLocal={remove} close={()=>{}} onOpen={()=>{}} onJump={()=>{}}/>));
  await act(async()=>buttons("Verify by playing the private backup")!.click());
  const player=host.querySelector<HTMLAudioElement>('audio[aria-label="Private backup audio"]')!;
  expect(player.src).toMatch(/^blob:/);
  expect(buttons("Remove audio from this device")).toBeUndefined();
  Object.defineProperty(player,"played",{get:()=>({length:1,start:()=>0,end:()=>0.9})});
  await act(async()=>player.dispatchEvent(new Event("timeupdate")));
  expect(remove).not.toHaveBeenCalled();
  await act(async()=>buttons("Remove audio from this device")!.click());
  expect(remove).toHaveBeenCalledOnce();
});
it("loads the cloud copy back into the main player after local cleanup",async()=>{
  await act(async()=>root.render(<RehearsalReview session={{...session,chunks:0,localAudioRemoved:true}} initialMs={0} close={()=>{}} onOpen={()=>{}} onJump={()=>{}}/>));
  expect(host.querySelector('audio[aria-label="Rehearsal audio"]')).toBeNull();
  await act(async()=>buttons("Load private backup")!.click());
  const player=host.querySelector<HTMLAudioElement>('audio[aria-label="Rehearsal audio"]');
  expect(player?.src).toMatch(/^blob:/);
});
