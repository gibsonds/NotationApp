import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installChartPrintTitle } from "../chart-print-title";

let controller: ReturnType<typeof installChartPrintTitle>;
let songTitle: string | undefined;
beforeEach(() => {
  document.title = "InferMusic Charts";
  songTitle = "Ballad of the bottle";
  controller = installChartPrintTitle(window, () => songTitle);
});
afterEach(() => { controller.dispose(); vi.unstubAllGlobals(); });

it("names a PDF from the chart when File → Print opens the dialog and restores afterward", () => {
  vi.stubGlobal("print", () => {
    expect(document.title).toBe("Ballad of the bottle");
    window.dispatchEvent(new Event("beforeprint"));
    window.dispatchEvent(new Event("afterprint"));
  });
  controller.print();
  expect(document.title).toBe("InferMusic Charts");
});

it("uses the current song for browser-initiated print and holds its title until afterprint", () => {
  songTitle = "  Another song  ";
  window.dispatchEvent(new Event("beforeprint"));
  expect(document.title).toBe("Another song");
  window.dispatchEvent(new Event("afterprint"));
  expect(document.title).toBe("InferMusic Charts");
});

it("leaves the page title alone when no named chart is open", () => {
  songTitle = undefined;
  window.dispatchEvent(new Event("beforeprint"));
  expect(document.title).toBe("InferMusic Charts");
  window.dispatchEvent(new Event("afterprint"));
  expect(document.title).toBe("InferMusic Charts");
});
