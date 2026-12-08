import { afterEach, expect, it } from "vitest";
import {
  clearEditTrace, formatEditTrace, recordEditTrace, recordEditTraceCommit,
  recordEditTracePersist, startEditTrace, startEditTraceSync, stopEditTrace, traceEditingKey,
  type EditTraceEvent,
} from "../edit-trace";

const report = () => JSON.parse(formatEditTrace());
afterEach(clearEditTrace);

it("ignores interactions while off and excludes typed content at runtime", () => {
  recordEditTrace("enter");
  expect(report().events).toEqual([]);
  startEditTrace();
  expect(traceEditingKey("A", false)).toBeUndefined();
  recordEditTrace("pretend private lyrics" as EditTraceEvent);
  recordEditTrace(traceEditingKey("ArrowLeft", true)!);
  stopEditTrace();
  recordEditTrace("enter");
  expect(report().events.map(({ event }: { event: string }) => event)).toEqual(["modified-left"]);
});

it("distinguishes local persistence and out-of-order sync results without including chart content", () => {
  startEditTrace();
  const first = { title: "private-title" };
  const next = { title: "private-title-2" };
  recordEditTraceCommit(first);
  recordEditTracePersist(first, true);
  const finishFirst = startEditTraceSync(first);
  recordEditTraceCommit(next);
  recordEditTracePersist(next, false);
  const finishNext = startEditTraceSync(next);
  finishNext("sync-queued");
  finishFirst("sync-ack");
  expect(report().events.map(({ event, revision }: { event: string; revision: number }) => [event, revision])).toEqual([
    ["commit", 1], ["local-write", 1], ["sync-start", 1],
    ["commit", 2], ["local-write-failed", 2], ["sync-start", 2],
    ["sync-queued", 2], ["sync-ack", 1],
  ]);
  expect(formatEditTrace()).not.toContain("private-title");
});

it("caps the report, resets it, and ignores old asynchronous results", () => {
  startEditTrace();
  const previous = startEditTraceSync();
  for (let i = 0; i < 700; i++) recordEditTrace("tab");
  expect(report().events).toHaveLength(600);
  expect(report().dropped).toBe(101);
  startEditTrace();
  previous("sync-ack");
  expect(report().events).toEqual([]);
  clearEditTrace();
  recordEditTrace("enter");
  expect(report().events).toEqual([]);
});
