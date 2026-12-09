import { beforeEach, describe, expect, it, vi } from "vitest";
import { findRehearsalHistory, matchingRehearsalSpans } from "../rehearsal-history";
import { listRehearsals, readEventLog, type RehearsalEvent, type RehearsalSession } from "../rehearsal-recording";

vi.mock("../rehearsal-recording", () => ({
  listRehearsals: vi.fn(),
  readEventLog: vi.fn(),
}));

const take = (id: string, startedAt = 10, overrides: Partial<RehearsalSession> = {}): RehearsalSession => ({
  id, owner: "user-1", startedAt, endedAt: startedAt + 10000, mimeType: "audio/mp4",
  bitrate: 160000, state: "complete", bytes: 12, chunks: 1, autoBackup: false, ...overrides,
});
const chart = (sessionId: string, elapsedMs: number, overrides: Partial<RehearsalEvent> = {}): RehearsalEvent => ({
  sessionId, seq: elapsedMs, elapsedMs, wallTime: 10 + elapsedMs,
  kind: "chart", chartId: "chart-1", bookId: "book-1", title: "Same title", ...overrides,
});
const identity = { chartId: "chart-1", bookId: "book-1" };

beforeEach(() => vi.resetAllMocks());

describe("matching rehearsal history", () => {
  it("matches exact chart and book IDs, even when titles changed or match unrelated charts", () => {
    const ranges = matchingRehearsalSpans(take("past"), [
      chart("past", 0, { chartId: "different" }),
      chart("past", 1000, { bookId: "other" }),
      chart("past", 2000, { title: "Former title" }),
      chart("past", 4000, { chartId: "different", title: "Same title" }),
      chart("past", 6000, { title: "Renamed" }),
      chart("other-session", 7000, { chartId: "different" }),
      chart("past", 8500, { kind: "stop" }),
    ], identity);
    expect(ranges.map(span => [span.startMs, span.endMs])).toEqual([[2000, 4000], [6000, 8500]]);
  });

  it("does not guess based on title or mix an identified book with a missing book", () => {
    const event = chart("past", 0, { bookId: undefined });
    expect(matchingRehearsalSpans(take("past"), [event], identity)).toEqual([]);
    expect(matchingRehearsalSpans(take("past"), [event], { chartId: "chart-1" })).toHaveLength(1);
    expect(matchingRehearsalSpans(take("past"), [event], {})).toEqual([]);
  });

  it("shows only other playable takes belonging to the same owner, newest first", async () => {
    const original = take("open");
    vi.mocked(listRehearsals).mockResolvedValue([
      take("old", 1), take("new", 2), take("broken", 3), original,
      take("foreign", 10, { owner: "user-2" }),
      take("in-progress", 11, { state: "recording" }),
      take("empty", 12, { bytes: 0 }),
    ]);
    vi.mocked(readEventLog).mockImplementation(async (_, id) => new Blob([
      id === "broken" ? "not-json" : JSON.stringify({ format: "charts-rehearsal-v1", events: [chart(id, 1000)] }),
    ]));
    const history = await findRehearsalHistory(original, identity);
    expect(history.entries.map(entry => [entry.session.id, entry.spans[0].startMs])).toEqual([["new", 1000], ["old", 1000]]);
    expect(history.skipped).toBe(1);
    expect(vi.mocked(readEventLog).mock.calls).toEqual([["user-1", "broken"], ["user-1", "new"], ["user-1", "old"]]);
  });

  it("doesn't open storage for missing identity or cancelled requests", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await findRehearsalHistory(take("open"), {}, undefined);
    await findRehearsalHistory(take("open"), identity, ctrl.signal);
    expect(listRehearsals).not.toHaveBeenCalled();
  });
});
