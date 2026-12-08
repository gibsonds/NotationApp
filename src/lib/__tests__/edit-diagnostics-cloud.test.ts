import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ sub: "signed-in-user" as string | null }));
vi.mock("@/lib/auth", () => ({
  browserRequestHeaders: () => ({ "x-notation-request": "1" }),
  getSnapshot: () => ({ status: state.sub ? "signed-in" : "signed-out", verifiedAccount: state.sub ? { sub: state.sub } : null }),
  subscribe: () => () => {},
}));
let detach: (() => void) | undefined;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/auth-api");
  window.localStorage.clear();
  state.sub = "signed-in-user";
});
afterEach(() => {
  detach?.();
  detach = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("defaults on for signed-in users, shares counts only, and respects a durable browser opt-out", async () => {
  const fetchMock = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  const { attachEditDiagnostics, setEditDiagnosticsAllowed, didUploadEditDiagnostics, editDiagnosticsAllowed } = await import("../edit-diagnostics-cloud");
  const { isEditTraceRecording, recordEditTrace, recordEditTraceCommit } = await import("../edit-trace");
  detach = attachEditDiagnostics();
  expect(isEditTraceRecording()).toBe(true);
  recordEditTrace("arrow-left");
  recordEditTraceCommit({ title: "an unpublished lyric" });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [, request] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  const body = JSON.parse(request.body as string);
  expect(body.counts).toEqual({ "arrow-left": 1, commit: 1 });
  expect(body).not.toHaveProperty("events");
  expect(request.body).not.toContain("an unpublished lyric");
  expect(didUploadEditDiagnostics()).toBe(true);
  setEditDiagnosticsAllowed(false);
  expect(editDiagnosticsAllowed()).toBe(false);
  expect(isEditTraceRecording()).toBe(false);
  recordEditTrace("arrow-right");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("does not begin capture or upload signed out", async () => {
  state.sub = null;
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const { attachEditDiagnostics } = await import("../edit-diagnostics-cloud");
  const { isEditTraceRecording, recordEditTrace } = await import("../edit-trace");
  detach = attachEditDiagnostics();
  expect(isEditTraceRecording()).toBe(false);
  recordEditTrace("arrow-left");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetchMock).not.toHaveBeenCalled();
});
