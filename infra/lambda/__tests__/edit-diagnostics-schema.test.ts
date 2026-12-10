import { expect, it } from "vitest";
import { parseDiagnosticBatch } from "../edit-diagnostics-schema";

const batch = { version: 1, id: "9a8b7c6d-1234-4123-89ab-123456789abc", elapsedSeconds: 10, counts: { "arrow-left": 5, commit: 1 } };
it("accepts only coarse count reports without chart content", () => {
  expect(parseDiagnosticBatch(batch)).toEqual(batch);
  expect(parseDiagnosticBatch({ ...batch, songTitle: "private" })).toBeNull();
  expect(parseDiagnosticBatch({ ...batch, counts: { ...batch.counts, "private lyric": 1 } })).toBeNull();
  expect(parseDiagnosticBatch({ ...batch, counts: { "arrow-left": 600, commit: 1 } })).toBeNull();
  expect(parseDiagnosticBatch({ ...batch, elapsedSeconds: 11 })).toBeNull();
});
