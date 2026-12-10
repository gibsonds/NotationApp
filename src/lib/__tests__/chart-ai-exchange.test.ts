import { describe, expect, it } from "vitest";
import { buildChartTask, findSection, MAX_DRAFT, readChartDraft } from "../chart-ai-exchange";
import { applyPatch } from "../patches";
import type { Score } from "../schema";

const token = "2a6db184-a65a-4b9a-a0f8-e7dfb37f07cb";
const verse = { id: "private-verse-id", label: "Verse 1", lines: [{ chords: "Am", lyrics: "Shared lyric" }, { chords: "Dm", lyrics: "Second line" }] };
const chorus = { id: "private-chorus-id", label: "Private chorus", lines: [{ chords: "F", lyrics: "Do not disclose" }] };
const score = { id: "private-score", sections: [verse, chorus], metadata: { notes: "private metadata" }, annotations: [{ text: "private annotation" }] } as unknown as Score;
const draft = (changes: unknown, request = token) => JSON.stringify({ format: "charts-draft-v1", request, changes });

describe("portable chart drafts", () => {
  it("exports only selected line text and the task, no chart identity or other content", () => {
    const task = buildChartTask(findSection(score, verse.id), "Suggest changes to the chords", token);
    expect(task).toContain("Shared lyric");
    expect(task).toContain("Suggest changes to the chords");
    expect(task).toContain(token);
    expect(task).not.toMatch(/private|Do not disclose/i);
  });

  it("returns exact before/after and only mutates the selected line upon apply", () => {
    const result = readChartDraft(draft([{ line: 2, chords: "Dm7     G" }]), token, verse);
    expect(result.changes).toEqual([{ line: 2, field: "chords", before: "Dm", after: "Dm7     G" }]);
    const next = result.patches.reduce(applyPatch, score);
    expect(next.sections[0].lines).toEqual([verse.lines[0], { ...verse.lines[1], chords: "Dm7     G" }]);
    expect(next.sections[1]).toBe(chorus);
    expect(next.annotations).toBe(score.annotations);
    expect(score.sections[0].lines[1].chords).toBe("Dm");
  });

  it("accepts a single fenced JSON payload and no-op edits", () => {
    expect(readChartDraft(["```json", draft([{ line: 1, chords: "Am" }]), "```"].join("\n"), token, verse)).toEqual({ changes: [], patches: [] });
  });

  it("rejects other request identities, duplicate, nonexistent, and cross-section edits", () => {
    expect(() => readChartDraft(draft([], "399fe581-d164-4573-8f76-c7e8a685f53b"), token, verse)).toThrow("different request");
    expect(() => readChartDraft(draft([{ line: 1, chords: "G" }, { line: 1, lyrics: "New" }]), token, verse)).toThrow("more than once");
    expect(() => readChartDraft(draft([{ line: 3, lyrics: "New" }]), token, verse)).toThrow("outside");
    expect(() => readChartDraft(draft([{ line: 1, chords: "G", sectionId: chorus.id }]), token, verse)).toThrow("unsupported");
  });

  it("rejects excessive/reordered inputs, visual control characters and typed patch operations", () => {
    for (const input of [
      "x".repeat(MAX_DRAFT + 1), "here’s your draft " + draft([]),
      draft([{ line: 1, chords: "G\nD" }]), draft([{ line: 1, chords: "G\u202eD" }]),
      draft([{ line: 1, lyrics: "L".repeat(401) }]), draft([{ line: 1, op: "delete_song" }]),
      draft([{ line: 1 }]), draft([{ line: 0, lyrics: "bad" }]),
    ]) expect(() => readChartDraft(input, token, verse)).toThrow();
  });

  it("blocks ambiguous section ids and lyric changes that would silently shift word markings", () => {
    expect(() => findSection({ ...score, sections: [verse, verse] }, verse.id)).toThrow();
    const marked = { ...verse, lines: [{ ...verse.lines[0], highlightRanges: [[0, 2] as [number, number]] }] };
    expect(() => readChartDraft(draft([{ line: 1, lyrics: "New" }]), token, marked)).toThrow("preserve the markings");
    expect(readChartDraft(draft([{ line: 1, chords: "Em" }]), token, marked).patches).toHaveLength(1);
  });
});
