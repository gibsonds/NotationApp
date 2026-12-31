import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Recorder from "../RehearsalRecorder";

const mock=vi.hoisted(()=>({
  auth:{status:"signed-in",verifiedAccount:{sub:"owner"},activeSongbookId:"book",memberships:[{songbookId:"book"}]},
  list:vi.fn(),backup:vi.fn(),catalog:vi.fn(),
}));
vi.mock("@/lib/auth",()=>({AUTH_ENABLED:true,BeforeSongbookSwitchEvent:"test-book-switch",getSnapshot:()=>mock.auth,subscribe:()=>()=>{}}));
vi.mock("@/lib/song-bank",()=>({getSongs:()=>[]}));
vi.mock("@/lib/song-sets",()=>({getSets:()=>[]}));
vi.mock("@/lib/songbook-storage",()=>({songbookScopeIsCurrent:()=>true}));
vi.mock("@/store/score-store",()=>({useScoreStore:{getState:()=>({uiState:{}})}}));
vi.mock("@/lib/rehearsal-recording",()=>({listRehearsals:mock.list}));
vi.mock("@/lib/rehearsal-cloud",()=>({REHEARSAL_CLOUD_ENABLED:true,backupRehearsal:mock.backup,listSyncedRehearsals:mock.catalog}));

let host:HTMLDivElement,root:ReturnType<typeof createRoot>;
const take={id:"one",owner:"account:owner",state:"complete",bytes:64000,autoBackup:false,startedAt:1000};
const button=(name:string)=>[...host.querySelectorAll("button")].find(b=>(b.getAttribute("aria-label")||b.textContent)===name);
beforeEach(()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  mock.list.mockReset().mockResolvedValue([take]);
  mock.backup.mockReset().mockResolvedValue(undefined);
  mock.catalog.mockReset().mockResolvedValue([]);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
async function open() {
  await act(async()=>root.render(<Recorder/>));
  await act(async()=>button("Rehearsal recorder")!.click());
}

it("backs up only the explicitly selected local-only take and keeps its local export",async()=>{
  const second={...take,id:"two",startedAt:2000};
  mock.list.mockResolvedValue([take,second]);
  mock.backup.mockImplementation(async()=>{mock.list.mockResolvedValue([{...take,cloud:"saved"},second]);});
  await open();
  expect(mock.backup).not.toHaveBeenCalled();
  await act(async()=>[...host.querySelectorAll("button")].filter(b=>b.textContent==="Back up now")[1].click());
  expect(mock.backup).toHaveBeenCalledExactlyOnceWith(take,"manual",expect.any(Function));
  expect(host.textContent).toContain("Backed up to S3");
  expect(host.textContent).toContain("Not backed up");
  expect(button("Export audio")).toBeDefined();
});

it("preserves the local take and won't upload it on reconnect after a failed manual attempt",async()=>{
  mock.backup.mockRejectedValueOnce(Error("Network interrupted"));
  await open();
  await act(async()=>button("Back up now")!.click());
  expect(host.textContent).toContain("Network interrupted");
  expect(button("Retry backup")?.disabled).toBe(false);
  expect(button("Export audio")).toBeDefined();
  await act(async()=>window.dispatchEvent(new Event("online")));
  expect(mock.backup).toHaveBeenCalledTimes(1);
});

it("does not disable starting a new take while a completed take uploads",async()=>{
  let finish!:()=>void;
  mock.backup.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
  await open();
  await act(async()=>button("Back up now")!.click());
  expect(host.textContent).toContain("Uploading");
  expect(button("● Start rehearsal")?.disabled).toBe(true);
  const consent=[...host.querySelectorAll("label")].find(label=>label.textContent?.includes("Everyone agrees to record"))!.querySelector("input")!;
  await act(async()=>consent.click());
  expect(button("● Start rehearsal")?.disabled).toBe(false);
  await act(async()=>finish());
});

it("groups stored takes in one rehearsal report and never removes local media on upload alone",async()=>{
  mock.list.mockResolvedValue([{...take,id:"two",startedAt:2000,rehearsalId:"group",cloud:"saved"},{...take,rehearsalId:"group",cloud:"saved"}]);
  await open();
  expect(host.textContent).toContain("2 takes");
  expect([...host.querySelectorAll("button")].filter(b=>b.textContent==="Rehearsal report")).toHaveLength(1);
  expect(button("Remove from this device")).toBeUndefined();
  await act(async()=>button("Continue this rehearsal")!.click());
  expect(button("Start another take in this rehearsal")).toBeDefined();
});

it("offers repair for a legacy backup and shows backed-up reports on another device",async()=>{
  const legacy={...take,cloud:"saved"};
  mock.list.mockResolvedValue([legacy]);
  mock.catalog.mockResolvedValue([{...take,id:"remote",cloud:"saved",reportSynced:true,localAudioRemoved:true,syncedEventsBytes:100}]);
  await open();
  expect(host.textContent).toContain("Synced report");
  expect(host.textContent).toContain("Private report ready");
  await act(async()=>button("Sync report (no re-upload)")!.click());
  expect(mock.backup).toHaveBeenCalledExactlyOnceWith(legacy,"manual",expect.any(Function));
});
