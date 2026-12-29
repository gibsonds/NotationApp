import { describe, expect, it } from "vitest";
import { chartFile, draftToScore, lineKind, newDraft, readDraftBook, WRITER_STORAGE } from "../songwriting-drafts";
import { ScoreSchema } from "../schema";

describe("songwriting draft", () => {
  it("recognizes chords, slash bass, extensions, barlines, and not ordinary prose", () => {
    for (const line of ["C G Am F", "| Cmaj7  D/F# | B♭m7 C7(b9) | x2", "F#sus4", "Aø7 D+"]) {
      expect(lineKind(line)).toBe("chords");
    }
    for (const line of ["A walk through the city", "G is a letter", "Dancing", "Am I here?", ""]) {
      expect(lineKind(line)).toBe("text");
    }
    expect(lineKind("[Verse 1]")).toBe("section");
  });
  it("creates independent charts preserving every lyric and chord space", () => {
    const draft = { ...newDraft(), text: "[Verse 1]\nC      G/B\n  We built a little room  \n\nAm F\n[Chorus]\nAn empty sky\n" };
    const score = draftToScore(draft);
    expect(score.id).not.toBe(draftToScore(draft).id);
    expect(score.sections.map(s => s.lines)).toEqual([
      [{ chords: "C      G/B", lyrics: "  We built a little room  " }, { chords: "", lyrics: "" }, { chords: "Am F", lyrics: "" }],
      [{ chords: "", lyrics: "An empty sky" }, { chords: "", lyrics: "" }],
    ]);
    expect(ScoreSchema.safeParse(JSON.parse(chartFile(draft)).score).success).toBe(true);
    expect(draft.text).toContain("  We built a little room  ");
  });
  it("restores draft data and refuses invalid storage", () => {
    const draft = { ...newDraft(), text: "a line\n  another  \n" };
    const book = { activeId: draft.id, drafts: [draft] };
    expect(readDraftBook({ getItem: k => k === WRITER_STORAGE ? JSON.stringify(book) : null })).toEqual(book);
    expect(() => readDraftBook({ getItem: () => "not JSON" })).toThrow();
  });
});
