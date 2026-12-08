import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ChordChartView from "../ChordChartView";
import { DEFAULT_UI_STATE, useScoreStore } from "@/store/score-store";
import type { Score } from "@/lib/schema";
import { clearEditTrace, formatEditTrace, startEditTrace } from "@/lib/edit-trace";

const original = "|G G#11 | G6 G | D | D      |G G#11 |G6 G | D | D";
const score: Score = {
  id: "twig-test", title: "Twig", composer: "", tempo: 120, timeSignature: "4/4",
  keySignature: "D", measures: 1, anacrusis: false, staves: [], chordSymbols: [],
  rehearsalMarks: [], repeats: [], measureChanges: [], form: [], metadata: {}, annotations: [],
  sections: [{ id: "bridge", label: "Bridge", lines: [
    { chords: original, lyrics: "" }, { chords: "|Em | G |", lyrics: "" },
  ] }],
};
let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useScoreStore.setState({ score: structuredClone(score), history: [structuredClone(score)],
    historyIndex: 0, uiState: { ...DEFAULT_UI_STATE } });
  container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<ChordChartView score={score} />));
});
afterEach(async () => { clearEditTrace(); await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
function button(name: string) {
  const found = [...container.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === name);
  expect(found).toBeDefined(); return found!;
}
async function click(el: Element) { await act(async () => el.dispatchEvent(new MouseEvent("click", { bubbles: true }))); }

it("opens a selectable whole chord line without right clicking and cancels without mutation", async () => {
  await click(button("Edit chords: Bridge, line 1"));
  const field = container.querySelector("textarea")!;
  expect(field.value).toBe(original);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(original.length);
  await click(button("Cancel"));
  expect(container.querySelector("textarea")).toBeNull();
  expect(useScoreStore.getState().score?.sections).toEqual(score.sections);
});
it("offers line actions by a visible button and keyboard", async () => {
  await click(button("Line actions: Bridge, line 1"));
  expect(button("Edit chord line (text)")).toBeDefined();
  await click(button("Edit chord line (text)"));
  await click(button("Cancel"));
  const row = container.querySelector('[data-bar-line="bridge-0"]')!;
  const event = new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => row.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(button("Edit chord line (text)")).toBeDefined();
});
it("captures right click on the row gutter instead of Chrome's menu", async () => {
  const row = container.querySelector('[data-bar-line="bridge-0"]')!;
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => row.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(button("Edit chord line (text)")).toBeDefined();
});
it("does not show edit controls in perform mode", async () => {
  await act(async () => root.render(<ChordChartView score={score} performMode />));
  expect(container.querySelector('[aria-label="Edit chords: Bridge, line 1"]')).toBeNull();
  expect(container.querySelector('[aria-label="Line actions: Bridge, line 1"]')).toBeNull();
});
it("saves replacement of the duplicate only and supports undo", async () => {
  await click(button("Edit chords: Bridge, line 1"));
  const field = container.querySelector("textarea")!;
  const cleaned = "|G G#11 | G6 G | D | D";
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, cleaned);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Done"));
  expect(useScoreStore.getState().score!.sections[0].lines[0].chords.trim()).toBe(cleaned);
  expect(useScoreStore.getState().score!.sections[0].lines[1]).toEqual(score.sections[0].lines[1]);
  await act(async () => useScoreStore.getState().undo());
  expect(useScoreStore.getState().score!.sections).toEqual(score.sections);
});

it("renders a whole-row draft in the chart without writing it, and cancels cleanly", async () => {
  await click(button("Edit chords: Bridge, line 1"));
  const field = container.querySelector("textarea")!;
  const edited = "|C#m    B";
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, edited);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const row = container.querySelector('[data-bar-line="bridge-0"]')!;
  expect(row.querySelector("[data-chord-draft]")?.textContent).toBe(edited);
  expect(useScoreStore.getState().score!.sections[0].lines[0].chords).toBe(original);
  expect(useScoreStore.getState().historyIndex).toBe(0);
  await click(button("Cancel"));
  expect(row.querySelector("[data-chord-draft]")).toBeNull();
  expect(useScoreStore.getState().score!.sections).toEqual(score.sections);
});

it("renders an in-place token draft and only changes the score on Enter", async () => {
  const row = container.querySelector('[data-bar-line="bridge-0"]')!;
  await act(async () => row.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  })));
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Chord"]')!;
  expect(field.value).toBe("|");
  await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", {
    key: "ArrowRight", ctrlKey: true, bubbles: true, cancelable: true,
  })));
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Chord"]')!;
  expect(input.value).toBe("G");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "A");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(row.querySelector("[data-chord-draft]")?.textContent).toBe(original.replace("|G ", "|A "));
  expect(useScoreStore.getState().historyIndex).toBe(0);
  expect(useScoreStore.getState().score!.sections[0].lines[0].chords).toBe(original);
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  })));
  expect(useScoreStore.getState().score!.sections[0].lines[0].chords).toBe(original.replace("|G ", "|A "));
  expect(useScoreStore.getState().historyIndex).toBe(1);
});

it("records pointer controls, navigation and canceled preview without chord text", async () => {
  startEditTrace();
  const control = button("Edit chords: Bridge, line 1");
  await act(async () => control.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })));
  await click(control);
  const field = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "D#m7");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  });
  await click(button("Cancel"));
  const trace = JSON.parse(formatEditTrace());
  expect(trace.counts).toMatchObject({ "mouse-control": 1, "open-chord-row": 1, "arrow-left": 1, preview: 1, cancel: 1 });
  expect(trace.counts.commit).toBeUndefined();
  expect(formatEditTrace()).not.toContain("D#m7");
});
