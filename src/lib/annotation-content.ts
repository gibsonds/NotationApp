import { parseAsciiTab } from "@/lib/riff-ascii";
import { DEFAULT_TUNING, type Annotation, type Riff } from "@/lib/schema";

export type AnnotationKind = NonNullable<Annotation["kind"]>;
export type AnnotationDraft = Pick<Annotation, "text" | "color" | "visibility" | "label"> & {
  kind: AnnotationKind;
};

type Fret = number | "x";
export type ChordShape = { name: string; frets: Fret[]; firstFret: number; fretCount: number };
export type AnnotationContent =
  | { kind: "text"; text: string }
  | { kind: "chord"; shapes: ChordShape[] }
  | { kind: "tab"; riff: Riff }
  | { kind: "notes"; groups: string[][] };

type Result = { content: AnnotationContent; error?: never } | { content?: never; error: string };

export const ANNOTATION_FORMATS: Record<AnnotationKind, { label: string; hint: string; placeholder: string }> = {
  text: { label: "Text", hint: "", placeholder: "Add a note…" },
  chord: { label: "Chord Diagram", hint: "Enter six frets per chord (low E to high e), with optional names. Separate shapes with spaces, |, or new lines. x = muted, 0 = open. For spaced frets, use | between chords.", placeholder: "xx7799 xx7777 xx5557" },
  tab: { label: "Tab", hint: "Paste six-line tab (up to four bars) or type fret shapes like x32010 320003.", placeholder: "x32010 320003" },
  notes: { label: "Notes", hint: "Type note names. Use | or commas to separate groups; octaves are optional.", placeholder: "E F# B | D F# B" },
};

const COMPACT_SHAPE = /^[xX\d]{6}$/;
const FRET = /^(?:x|[0-9]|1[0-9]|2[0-4])$/i;
const CHORD_HINT = "Enter six frets, e.g. Am x02210 or Bm x 14 16 16 15 14.";

function chordShape(name: string, digits: string[]): ChordShape | string {
  if (digits.length !== 6 || digits.some((s) => !FRET.test(s))) return CHORD_HINT;
  const frets = digits.map((s): Fret => s.toLowerCase() === "x" ? "x" : Number(s));
  if (frets.every((f) => f === "x")) return "Play at least one string in each chord.";
  const played = frets.filter((f): f is number => typeof f === "number" && f > 0);
  const firstFret = played.length && Math.max(...played) > 5 ? Math.min(...played) : 1;
  const fretCount = played.length ? Math.max(4, Math.max(...played) - firstFret + 1) : 4;
  if (fretCount > 8) return "Keep each chord shape within eight frets.";
  return { name, frets, firstFret, fretCount };
}

// Keep legacy free-form labels (e.g. "Voicing 2") while preventing an
// invalid/undelimited fingering from disappearing into a label.
function containsFingering(tokens: string[]): boolean {
  let consecutive = 0;
  for (const token of tokens) {
    if (/^[xX\d]{3,}$/.test(token)) return true;
    consecutive = FRET.test(token) ? consecutive + 1 : 0;
    if (consecutive >= 6) return true;
  }
  return false;
}

/** Compact shapes terminate each chord, so a preceding fingering must never
 * become the next chord's name. Explicit separators disambiguate spaced
 * multi-digit frets (and allow mixing compact and spaced notation). */
function parseChordDiagrams(text: string): Result {
  const shapes: ChordShape[] = [];
  const segments = text.split(/[|,;\n]+/).map((part) => part.trim()).filter(Boolean);
  for (const segment of segments) {
    const tokens = segment.split(/\s+/);
    if (tokens.some((token) => COMPACT_SHAPE.test(token))) {
      let name: string[] = [];
      for (const token of tokens) {
        if (!COMPACT_SHAPE.test(token)) {
          // A malformed fret string is not a musical label. Require an
          // explicit separator for spaced shapes mixed with compact ones.
          name.push(token);
          if (containsFingering(name)) return { error: CHORD_HINT };
          continue;
        }
        const shape = chordShape(name.join(" "), token.split(""));
        if (typeof shape === "string") return { error: shape };
        shapes.push(shape);
        name = [];
      }
      if (name.length) return { error: CHORD_HINT };
    } else {
      const name = tokens.slice(0, -6);
      if (containsFingering(name)) return { error: "Separate spaced chord shapes with | or a new line." };
      const shape = chordShape(name.join(" "), tokens.slice(-6));
      if (typeof shape === "string") return { error: shape };
      shapes.push(shape);
    }
    if (shapes.length > 8) return { error: "Use up to eight chord diagrams per annotation." };
  }
  return shapes.length ? { content: { kind: "chord", shapes } } : { error: CHORD_HINT };
}

export function parseAnnotationContent(kind: AnnotationKind, input: string, timeSignature?: string): Result {
  const text = input.trim();
  if (!text) return { error: "Enter something to add." };
  if (kind === "text") return { content: { kind, text } };
  if (text.length > 2400) return { error: "Keep musical annotations short." };
  if (kind === "chord") return parseChordDiagrams(text);
  if (kind === "tab") {
    const parsed = parseAsciiTab(text, { timeSignature: timeSignature ?? "4/4" });
    if (!parsed.bars.some((bar) => bar.events.some((event) => event.notes.length))) {
      return { error: "Enter a fret shape or paste guitar tab." };
    }
    if (parsed.bars.length > 4 || parsed.bars.some((bar) => bar.events.length > 24)) {
      return { error: "Use up to four short bars per floating annotation." };
    }
    return { content: { kind, riff: {
      id: "annotation-preview", label: "Guitar tab", kind: "tab",
      timeSignature: timeSignature ?? "4/4", bars: parsed.bars,
      tuning: parsed.tuning.length ? parsed.tuning : [...DEFAULT_TUNING],
      anchor: { sectionId: null, lineIdx: 0 }, visibility: "shared", source: "ascii", createdAt: 0,
    } } };
  }
  const groups = text.split(/[|,\n]+/).map((g) => g.trim()).filter(Boolean);
  if (groups.length === 0 || groups.length > 12) return { error: "Enter one to twelve groups of notes." };
  const notes = groups.map((g) => g.match(/[A-Ga-g][#b♯♭]?(?:-?\d)?/g) ?? []);
  if (notes.some((group, i) => !group.length || group.length > 12 || group.join("") !== groups[i].replace(/\s/g, ""))) {
    return { error: "Use note names such as E F# B or C4 Eb4 G4." };
  }
  return { content: { kind, groups: notes.map((group) => group.map((note) =>
    note[0].toUpperCase() + note.slice(1).replace("#", "♯").replace("b", "♭"),
  )) } };
}
