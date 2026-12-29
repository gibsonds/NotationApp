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

import { alignedAnchors, anchorIssues, detachAnchorLine, insertAnchor, parseAnchors, readWriterPrefs, songForm, writerKeyHint } from "../songwriting-drafts";

describe("writer layout and anchors", () => {
  it("recognizes section names without turning prose into sections", () => {
    const text = "Verse 1\nHere is a line\nVerse 2:\n[Chorus]\nBridge the gap\n[Verse 3]:\nChorus\nBridge\nChorus";
    expect(songForm(text).map(s => s.code).join("")).toBe("VVCVCBC");
    expect(lineKind("Bridge the gap")).toBe("text");
    expect(lineKind("Pre-Chorus")).toBe("section");
  });
  it("inserts at the selected lyric position without removing text, tracks inserted text, and detaches", () => {
    const source = "Verse 1\nA tiny thought.";
    const pos = source.indexOf("thought");
    const anchored = insertAnchor(source, pos, "G/B")!;
    expect(anchored.text).toBe("Verse 1\nA tiny [G/B]thought.");
    const moved = anchored.text.replace("A tiny ", "A little ");
    expect(parseAnchors(moved.split("\n")[1])).toMatchObject({ lyrics: "A little thought.", anchors: [{ chord: "G/B", col: 9 }] });
    const detached = detachAnchorLine(anchored.text, anchored.caret)!;
    expect(detached.text).toBe("Verse 1\n       G/B\nA tiny thought.");
    expect(draftToScore({ ...newDraft(), text: anchored.text }).sections[0].lines).toEqual([{ chords: "       G/B", lyrics: "A tiny thought." }]);
    expect(insertAnchor(anchored.text, pos + 2, "C")).toBeNull();
  });
  it("refuses chart conversion when anchors overlap instead of silently displacing them", () => {
    const text = "[Cmaj7]a[G]b";
    expect(anchorIssues(text)).toEqual([1]);
    expect(alignedAnchors(text)).toBeNull();
    expect(detachAnchorLine(text, 0)).toBeNull();
    expect(() => draftToScore({ ...newDraft(), text })).toThrow(/overlap/);
    expect(parseAnchors("word [aside] [G]text").lyrics).toBe("word [aside] text");
    expect(alignedAnchors("\t[G]text")).toEqual({ chords: "        G", lyrics: "\ttext" });
  });
  it("suggests but does not apply a key from free and anchored chords", () => {
    const text = "Verse\nC F\n[G7]A line of text [C]ends";
    expect(writerKeyHint(text)?.key).toBe("C");
    expect(writerKeyHint("C")?.tentative).toBe(true);
    expect(writerKeyHint("Only words")).toBeNull();
    expect(draftToScore({ ...newDraft(), text: "D G A D" }).keySignature).toBe("C");
  });
  it("protects device layout settings against invalid bounds", () => {
    expect(readWriterPrefs({ getItem: () => '{"fontSize":99,"margin":-4}' })).toEqual({ fontSize: 36, margin: 4 });
    expect(readWriterPrefs({ getItem: () => "{bad}" })).toEqual({ fontSize: 20, margin: 16 });
  });
});
