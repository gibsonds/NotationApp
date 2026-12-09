import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PerformRehearsalNotes, { PerformSectionRehearsalNotes } from "../PerformRehearsalNotes";
import { readRehearsalChartNotes, type RehearsalChartDestination } from "@/lib/rehearsal-chart-jump";

let host:HTMLDivElement, root:Root;
const destination:RehearsalChartDestination={chartId:"one",elapsedMs:42000,sessionId:"take",owner:"local-device",addAnnotation:true,sectionId:"chorus",nonce:1};
const sections=new Map([["chorus","Chorus"]]);
const button=(label:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent?.trim()===label)!;
beforeEach(()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const data=new Map<string,string>();
  vi.stubGlobal("localStorage",{
    get length(){return data.size;},
    getItem:(key:string)=>data.get(key)??null,
    setItem:(key:string,value:string)=>data.set(key,value),
    key:(index:number)=>[...data.keys()][index]??null,
  });
  host=document.createElement("div");
  document.body.append(host);
  root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const render=(chartId="one",hidden=false,request:RehearsalChartDestination|undefined=destination)=>act(async()=>{
  root.render(<PerformRehearsalNotes chartId={chartId} title="Example" sections={sections} hidden={hidden} destination={request}>
    <PerformSectionRehearsalNotes sectionId="chorus" />
  </PerformRehearsalNotes>);
});
const input=(text:string)=>act(async()=>{
  const field=host.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,text);
  field.dispatchEvent(new Event("input",{bubbles:true}));
});

it("only saves explicit nonempty text, keeps the take timestamp and shows the section pin",async()=>{
  await render();
  expect(host.querySelector('[aria-label="Add private chart note"]')).not.toBeNull();
  expect(host.textContent).toContain("Example · Chorus · Take 0:42");
  expect(button("Save note").disabled).toBe(true);
  expect(readRehearsalChartNotes("one")).toEqual([]);
  await input("  Work on this entrance.  ");
  expect(readRehearsalChartNotes("one")).toEqual([]);
  await act(async()=>button("Save note").click());
  expect(readRehearsalChartNotes("one")[0]).toMatchObject({sectionId:"chorus",atMs:42000,sessionId:"take",text:"Work on this entrance."});
  await act(async()=>button("1 private note").click());
  expect(host.textContent).toContain("Work on this entrance.");
  expect(host.textContent).toContain("Chorus · Take 0:42");
  await act(async()=>button("Close").click());
  await render("two");
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.textContent).not.toContain("Rehearsal notes");
  await render("one",true);
  expect(host.textContent).not.toContain("Rehearsal notes");
});

it("cancels even with text and doesn't reopen the draft on returning to the same chart",async()=>{
  await render();
  await input("Unsaved");
  await act(async()=>button("Cancel").click());
  await render("two");
  await render("one");
  expect(host.querySelector('dialog')).toBeNull();
  expect(localStorage.length).toBe(0);
});
