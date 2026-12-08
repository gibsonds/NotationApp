import { parseAsciiTab } from "@/lib/riff-ascii";
import { DEFAULT_TUNING, type Annotation, type Riff } from "@/lib/schema";

export type AnnotationKind = NonNullable<Annotation["kind"]>;
export type AnnotationDraft = Pick<Annotation, "text" | "color" | "visibility" | "label"> & {
  kind: AnnotationKind;
};

type Fret = number | "x";
export type AnnotationContent =
  | { kind: "text"; text: string }
  | { kind: "chord"; name: string; frets: Fret[]; firstFret: number; fretCount: number }
  | { kind: "tab"; riff: Riff }
  | { kind: "notes"; groups: string[][] };

type Result = { content: AnnotationContent; error?: never } | { content?: never; error: string };

export const ANNOTATION_FORMATS: Record<AnnotationKind, { label: string; hint: string; placeholder: string }> = {
  text: { label: "Text", hint: "", placeholder: "Add a note…" },
  chord: { label: "Chord Diagram", hint: "Enter a chord name and six frets, low E to high e. Use x for muted, 0 for open.", placeholder: "Am x02210" },
  tab: { label: "Tab", hint: "Paste six-line tab (up to four bars) or type fret shapes like x32010 320003.", placeholder: "x32010 320003" },
  notes: { label: "Notes", hint: "Type note names. Use | or commas to separate groups; octaves are optional.", placeholder: "E F# B | D F# B" },
};

export function parseAnnotationContent(kind: AnnotationKind, input: string, timeSignature?: string): Result {
  const text = input.trim();
  if (!text) return { error: "Enter something to add." };
  if (kind === "text") return { content: { kind, text } };
  if (text.length > 2400) return { error: "Keep musical annotations short." };
  if (kind === "chord") {
    const compact = /^(?:(.+?)\s+)?([xX\d]{6})$/.exec(text);
    const tokens = text.split(/\s+/);
    const digits = compact ? compact[2].split("") : tokens.slice(-6);
    const name = compact ? compact[1] ?? "" : tokens.slice(0, -6).join(" ");
    if (digits.length !== 6 || digits.some((s) => !/^(?:x|[0-9]|1[0-9]|2[0-4])$/i.test(s))) {
      return { error: "Enter six frets, e.g. Am x02210 or Bm x 14 16 16 15 14." };
    }
    const frets = digits.map((s): Fret => s.toLowerCase() === "x" ? "x" : Number(s));
    const played = frets.filter((f): f is number => typeof f === "number" && f > 0);
    if (frets.every((f) => f === "x")) return { error: "Play at least one string." };
    const firstFret = played.length && Math.max(...played) > 5 ? Math.min(...played) : 1;
    const fretCount = played.length ? Math.max(4, Math.max(...played) - firstFret + 1) : 4;
    if (fretCount > 8) return { error: "Keep the chord shape within eight frets." };
    return { content: { kind, name, frets, firstFret, fretCount } };
  }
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
