import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AnnotationLayer from "../AnnotationLayer";
import { DEFAULT_UI_STATE, useScoreStore } from "@/store/score-store";
import { ScoreSchema } from "@/lib/schema";

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const score = ScoreSchema.parse({ id: "chart", title: "Annotation test" });
  useScoreStore.setState({ score, history: [score], historyIndex: 0,
    uiState: { ...DEFAULT_UI_STATE, annotationMode: true, performMode: true } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<AnnotationLayer />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function place() {
  const overlay = container.firstElementChild!;
  vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 900));
  for (const type of ["pointerdown", "pointerup"]) {
    await act(async () => overlay.dispatchEvent(new PointerEvent(type, { clientX: 240, clientY: 250, bubbles: true })));
  }
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
}

async function format(value: string, text: string) {
  const select = container.querySelector<HTMLSelectElement>('[aria-label="Annotation type"]')!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const field = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find((el) => el.textContent === label)!;
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
}

it.each([
  ["text", "Capo 2", ".line-clamp-2"],
  ["chord", "Am x02210", '[aria-label^="Chord diagram Am"]'],
  ["tab", "x32010 320003", "svg.riff-svg"],
  ["notes", "E F# B | D F# B", '[aria-label="Note names"]'],
])("places and displays a %s in Perform without leaving annotation mode", async (kind, text, selector) => {
  await place();
  await format(kind, text);
  await click("Add");
  expect(container.querySelector("[data-annotation-bubble] " + selector)).not.toBeNull();
  expect(useScoreStore.getState().score!.annotations[0]).toMatchObject({
    kind, text, visibility: "shared", anchorX: 0.3, anchorY: 250 / 900,
  });
});

it("does not replace an existing text note when editing is canceled", async () => {
  await place();
  await format("text", "Original");
  await click("Add");
  const bubble = container.querySelector("[data-annotation-bubble]")!;
  await act(async () => bubble.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
  await format("notes", "E F# B");
  await click("Cancel");
  expect(useScoreStore.getState().score!.annotations[0].text).toBe("Original");
});

it("previews, saves and reopens all three diagrams of a personal annotation", async () => {
  const text = "xx7799 xx7777 xx5557";
  await place();
  await format("chord", text);
  await click("Personal");
  const expected = ["Chord diagram x x 7 7 9 9", "Chord diagram x x 7 7 7 7", "Chord diagram x x 5 5 5 7"];
  const labels = (element: Element) => [...element.querySelectorAll('svg[role="img"]')].map((svg) => svg.getAttribute("aria-label"));
  expect(labels(container.querySelector('[role="dialog"]')!)).toEqual(expected);
  await click("Add");
  const bubble = container.querySelector("[data-annotation-bubble]")!;
  expect(labels(bubble)).toEqual(expected);
  expect(useScoreStore.getState().score!.annotations[0]).toMatchObject({ text, kind: "chord", visibility: "personal" });
  await act(async () => bubble.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
  expect(labels(container.querySelector('[role="dialog"]')!)).toEqual(expected);
  expect(container.querySelector("textarea")!.value).toBe(text);
  await click("Save");
  expect(labels(container.querySelector("[data-annotation-bubble]")!)).toEqual(expected);
});
