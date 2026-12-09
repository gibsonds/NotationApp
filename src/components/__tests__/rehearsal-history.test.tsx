import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RehearsalHistory from "../RehearsalHistory";
import { findRehearsalHistory } from "@/lib/rehearsal-history";
import type { RehearsalSession } from "@/lib/rehearsal-recording";

vi.mock("@/lib/rehearsal-history", () => ({ findRehearsalHistory: vi.fn() }));

const take: RehearsalSession = {
  id: "current", owner: "account:owner", startedAt: 1000, endedAt: 9000, mimeType: "audio/mp4",
  bitrate: 160000, state: "complete", bytes: 100, chunks: 1, autoBackup: false,
};
const older = { ...take, id: "previous", startedAt: 500 };
const song = { title: "Foggy Night", chartId: "chart", bookId: "book" };
const span = { ...song, startMs: 1234, endMs: 8999 };
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(findRehearsalHistory).mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows ranges for previous takes and queues the selected report to the exact timestamp", async () => {
  const open = vi.fn();
  vi.mocked(findRehearsalHistory).mockResolvedValue({ entries: [{ session: older, spans: [span] }], skipped: 0 });
  await act(async () => root.render(<RehearsalHistory session={take} song={song} onOpen={open}/>));
  const button = host.querySelector("button");
  expect(button?.textContent?.trim()).toBe("0:01–0:08");
  await act(async () => button?.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(older, 1234);
  expect(vi.mocked(findRehearsalHistory).mock.calls[0]?.slice(0, 2))
    .toEqual([{ owner: take.owner, id: take.id }, { bookId: song.bookId, chartId: song.chartId }]);
});

it("discards a previous song's results when the focused identity changes", async () => {
  let finish: (result: Awaited<ReturnType<typeof findRehearsalHistory>>) => void = () => {};
  vi.mocked(findRehearsalHistory)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ entries: [], skipped: 0 });
  const open = vi.fn();
  await act(async () => root.render(<RehearsalHistory session={take} song={song} onOpen={open}/>));
  const first = vi.mocked(findRehearsalHistory).mock.calls[0]?.[2];
  await act(async () => root.render(<RehearsalHistory session={take} song={{ ...song, chartId: "another" }} onOpen={open}/>));
  await act(async () => finish({ entries: [{ session: older, spans: [span] }], skipped: 0 }));
  expect(first?.aborted).toBe(true);
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("No other takes for this chart");
});
