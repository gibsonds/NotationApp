import { describe, expect, it } from "vitest";
import { copySectionChordsCommand } from "../chart-assistant-commands";
import type { ChordChartSection } from "../schema";

const verse3: ChordChartSection = {
  id: "v3", label: "Verse 3", lines: [
    { chords: "  E    | B7", lyrics: "Source lyric" }, { chords: "", lyrics: "" },
    { chords: "C#m", lyrics: "Source lyric two" },
  ],
};
const verse4: ChordChartSection = {
  id: "v4", label: "Verse 4", lines: [
    { chords: "", lyrics: "Destination lyric", underline: true },
    { chords: "A", lyrics: "Keep this line" },
    { chords: "A", lyrics: "Another destination lyric" },
  ],
};
describe("copy chart chords in the assistant", () => {
  it("copies chord strings in one operation without rewriting lyrics or empty source rows", () => {
    expect(copySectionChordsCommand("Copy chords from verse 3 to verse 4.", [verse3, verse4])).toEqual({
      message: "Copied chords from Verse 3 to Verse 4. Lyrics unchanged.",
      patches: [
        { op: "update_section_line", sectionId: "v4", lineIdx: 0, chords: "  E    | B7" },
        { op: "update_section_line", sectionId: "v4", lineIdx: 2, chords: "C#m" },
      ],
    });
  });
  it("does not partially change undersized or ambiguous destinations", () => {
    const prompt = "copy chords from Verse 3 to Verse 4";
    expect(copySectionChordsCommand(prompt, [verse3, { ...verse4, lines: verse4.lines.slice(0, 2) }])?.patches).toEqual([]);
    expect(copySectionChordsCommand(prompt, [verse3, verse4, { ...verse4, id: "other" }])?.patches).toEqual([]);
  });
  it("does not intercept unrelated assistant prompts", () => {
    expect(copySectionChordsCommand("Write a new chorus", [verse3, verse4])).toBeNull();
  });
});
