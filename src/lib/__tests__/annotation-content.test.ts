import { describe, expect, it } from "vitest";
import { parseAnnotationContent } from "@/lib/annotation-content";
import { AnnotationSchema, ScorePatchSchema } from "@/lib/schema";

describe("floating music annotation content", () => {
  it("parses legacy text and preserves the format on save and patch", () => {
    const base = { id: "a", anchorX: 0.5, anchorY: 0.5, text: "Capo 2", createdAt: 1 };
    expect(AnnotationSchema.parse(base).kind).toBeUndefined();
    expect(AnnotationSchema.parse({ ...base, kind: "chord", text: "Am x02210" }).kind).toBe("chord");
    expect(ScorePatchSchema.parse({
      op: "update_annotation", id: "a", updates: { kind: "notes", text: "E F# B" },
    })).toEqual({ op: "update_annotation", id: "a", updates: { kind: "notes", text: "E F# B" } });
  });

  it("keeps exact string order and supports shapes with two-digit frets", () => {
    expect(parseAnnotationContent("chord", "Am x02210").content).toEqual({
      kind: "chord", shapes: [{ name: "Am", frets: ["x", 0, 2, 2, 1, 0], firstFret: 1, fretCount: 4 }],
    });
    expect(parseAnnotationContent("chord", "Bm x 14 16 16 15 14").content).toMatchObject({
      shapes: [{ firstFret: 14, frets: ["x", 14, 16, 16, 15, 14] }],
    });
    expect(parseAnnotationContent("chord", "Voicing 2 x02210").content).toMatchObject({ shapes: [{ name: "Voicing 2" }] });
    expect(parseAnnotationContent("chord", "Am x0221").content).toBeUndefined();
    expect(parseAnnotationContent("chord", "xxxxxx").content).toBeUndefined();
  });

  it("renders every space-separated compact shape in order without treating prior shapes as a label", () => {
    expect(parseAnnotationContent("chord", "xx7799 xx7777 xx5557").content).toEqual({
      kind: "chord",
      shapes: [
        { name: "", frets: ["x", "x", 7, 7, 9, 9], firstFret: 7, fretCount: 4 },
        { name: "", frets: ["x", "x", 7, 7, 7, 7], firstFret: 7, fretCount: 4 },
        { name: "", frets: ["x", "x", 5, 5, 5, 7], firstFret: 5, fretCount: 4 },
      ],
    });
  });

  it("supports named, mixed compact and spaced frets with separators", () => {
    expect(parseAnnotationContent("chord", "Am x02210 C x32010 | Bm x 14 16 16 15 14\nG 320003").content)
      .toMatchObject({ kind: "chord", shapes: [
        { name: "Am", frets: ["x", 0, 2, 2, 1, 0] },
        { name: "C", frets: ["x", 3, 2, 0, 1, 0] },
        { name: "Bm", frets: ["x", 14, 16, 16, 15, 14] },
        { name: "G", frets: [3, 2, 0, 0, 0, 3] },
      ] });
  });

  it("rejects an invalid shape instead of silently dropping it or labeling another diagram", () => {
    for (const input of ["xx779 xx7777", "xx7799 xx7777 oops", "xx7799 xxxxxx", "Am x 0 2 2 1 0 G 3 2 0 0 0 3"]) {
      expect(parseAnnotationContent("chord", input).content, input).toBeUndefined();
    }
    expect(parseAnnotationContent("chord", Array(9).fill("xx7777").join(" ")).content).toBeUndefined();
  });

  it("uses the existing tab parser for pasted tab and fret shorthand", () => {
    const result = parseAnnotationContent("tab", "x32010 320003", "3/4").content;
    expect(result?.kind).toBe("tab");
    if (result?.kind !== "tab") throw new Error("Expected a tab");
    expect(result.riff.timeSignature).toBe("3/4");
    expect(result.riff.bars.flatMap((b) => b.events.flatMap((e) => e.notes))).toContainEqual(
      expect.objectContaining({ string: 5, fret: 3 }),
    );
    expect(parseAnnotationContent("tab", "e|---0---|\nB|---1---|\nG|---0---|\nD|---2---|\nA|---3---|\nE|-------|").content?.kind).toBe("tab");
    expect(parseAnnotationContent("tab", "nothing usable").content).toBeUndefined();
  });

  it("preserves note groups and accepts compact spelling without inventing octaves", () => {
    expect(parseAnnotationContent("notes", "EF#B, DF#B | C4 Eb4 G4").content).toEqual({
      kind: "notes", groups: [["E", "F♯", "B"], ["D", "F♯", "B"], ["C4", "E♭4", "G4"]],
    });
    expect(parseAnnotationContent("notes", "E H B").content).toBeUndefined();
  });
});
