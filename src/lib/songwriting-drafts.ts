import { v4 as uuid } from "uuid";
import { ScoreSchema, type Score, type ChordChartSection } from "./schema";
import { inferKey } from "./key-inference";
import { expandTabs } from "./chord-line";

export const WRITER_PREFERENCES = "charts.writer.preferences.v1";
export const DEFAULT_WRITER_PREFS = { fontSize: 20, margin: 16 };
export type WriterPrefs = typeof DEFAULT_WRITER_PREFS;
export function readWriterPrefs(storage: Pick<Storage, "getItem">): WriterPrefs {
  try {
    const p = JSON.parse(storage.getItem(WRITER_PREFERENCES) ?? "{}");
    return { fontSize: Number.isFinite(p.fontSize) ? Math.max(16, Math.min(36, p.fontSize)) : 20,
      margin: Number.isFinite(p.margin) ? Math.max(4, Math.min(96, p.margin)) : 16 };
  } catch { return DEFAULT_WRITER_PREFS; }
}

export const WRITER_STORAGE = "charts.writer.v1";
export const WRITER_HANDOFF = "charts.writer.handoff.v1";
export const WRITER_PATH = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/write/`;
export const CHARTS_PATH = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/`;

export interface Draft {
  id: string;
  text: string;
  updatedAt: number;
}
export interface DraftBook {
  activeId: string;
  drafts: Draft[];
}

export function newDraft(): Draft {
  return { id: uuid(), text: "", updatedAt: Date.now() };
}

export function readDraftBook(storage: Pick<Storage, "getItem">): DraftBook {
  const raw = storage.getItem(WRITER_STORAGE);
  if (!raw) {
    const draft = newDraft();
    return { activeId: draft.id, drafts: [draft] };
  }
  const book = JSON.parse(raw) as DraftBook;
  if (!Array.isArray(book.drafts) || !book.drafts.length ||
      !book.drafts.every(d => d && typeof d.id === "string" &&
        typeof d.text === "string" && typeof d.updatedAt === "number") ||
      !book.drafts.some(d => d.id === book.activeId)) {
    throw new Error("Invalid saved drafts");
  }
  return book;
}

/** A chord line must consist entirely of plausible chord symbols/bar notation.
 * Deliberately avoid guessing from prose, and preserve source spacing. */
const CHORD = /^[A-G][#b♯♭]?(?:(?:maj|min|m|M|dim|aug|sus|add|omit|no|alt|ø|°|Δ|△|,|\+|-|[#b♯♭]?\d|[()])*)?(?:\/[A-G][#b♯♭]?)?$/;
const SECTION = /^(verse|chorus|bridge|intro|outro|pre[- ]?chorus|post[- ]?chorus|refrain|instrumental|solo|tag|interlude)(?:\s+\d+)?$/i;
const SECTION_CODES: Record<string, string> = { verse: "V", chorus: "C", bridge: "B", intro: "I", outro: "O", prechorus: "P", postchorus: "Q", refrain: "R", instrumental: "X", solo: "S", tag: "T", interlude: "L" };

function sectionLabel(line: string): string | null {
  let candidate = line.trim();
  if (candidate.endsWith(":")) candidate = candidate.slice(0, -1).trim();
  if (candidate.startsWith("[") && candidate.endsWith("]")) candidate = candidate.slice(1, -1).trim();
  return SECTION.test(candidate) ? candidate : null;
}

export function songForm(text: string): { label: string; code: string }[] {
  return text.split("\n").flatMap(row => {
    const label = sectionLabel(row);
    if (!label) return [];
    const name = SECTION.exec(label)![1].toLowerCase().replace(/[- ]/g, "");
    return [{ label, code: SECTION_CODES[name] }];
  });
}

export function validWriterChord(chord: string): boolean {
  return chord.length <= 32 && CHORD.test(chord);
}

export type ChordAnchor = { chord: string; col: number; start: number; end: number };
export function parseAnchors(line: string): { lyrics: string; anchors: ChordAnchor[] } {
  const anchors: ChordAnchor[] = [];
  let lyrics = "";
  let last = 0;
  for (const match of line.matchAll(/\[([^\[\]\n]+)\]/g)) {
    if (!validWriterChord(match[1])) continue;
    const start = match.index!;
    lyrics += line.slice(last, start);
    const end = start + match[0].length;
    anchors.push({ chord: match[1], col: lyrics.length, start, end });
    last = end;
  }
  lyrics += line.slice(last);
  return { lyrics, anchors };
}

/** The chart uses monospace chord/lyric rows, which require separated chord
 * tokens. Do not silently shift chords when two anchors are closer than the
 * first chord's label: retain source and ask for space/detach correction. */
export function alignedAnchors(line: string): { chords: string; lyrics: string } | null {
  const { lyrics, anchors } = parseAnchors(line);
  let chords = "";
  for (const anchor of anchors) {
    const column = expandTabs(lyrics.slice(0, anchor.col)).length;
    if (chords && column <= chords.length) return null;
    chords = chords.padEnd(column, " ") + anchor.chord;
  }
  return { chords, lyrics };
}

export function anchorIssues(text: string): number[] {
  return text.split("\n").flatMap((row, i) => parseAnchors(row).anchors.length && !alignedAnchors(row) ? [i + 1] : []);
}

function lineAt(text: string, at: number): { start: number; end: number; row: string; col: number } {
  const start = at <= 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
  const next = text.indexOf("\n", at);
  const end = next < 0 ? text.length : next;
  return { start, end, row: text.slice(start, end), col: at - start };
}

export type SelectedChord = { chord: string; start: number; end: number };

/** Token spans are based on the unchanged raw source, including whitespace
 * and barlines. A partial selection within ONE chord selects the full token. */
export function selectedFreeChord(text: string, start: number, end = start): SelectedChord | null {
  if (start < 0 || end < start || end > text.length) return null;
  const row = lineAt(text, start);
  if (lineKind(row.row) !== "chords" || end > row.end) return null;
  const tokens = [...row.row.matchAll(/[^\s|:]+/g)].filter(m => validWriterChord(m[0]));
  // Native double-tap selection may include surrounding spaces. Strip only
  // spaces from the selected range; never allow more than one chord.
  if (end > start) {
    while (start < end && /[ \t]/.test(text[start])) start++;
    while (end > start && /[ \t]/.test(text[end - 1])) end--;
    if (start === end) return null;
  }
  for (const token of tokens) {
    const a = row.start + token.index!;
    const b = a + token[0].length;
    if (start >= a && end <= b && (start < b || start === end)) {
      return { chord: token[0], start: a, end: b };
    }
  }
  return null;
}

/** Move exactly one existing chord into a lyric anchor. Blank the source
 * token with equal-width spaces rather than shifting the remaining chord
 * columns or consuming bars. Offset is therefore stable in either direction.
 * The caller commits these two edits together only on explicit confirmation. */
export function moveFreeChord(text: string, source: SelectedChord, at: number): { text: string; caret: number } | null {
  const selected = selectedFreeChord(text, source.start, source.end);
  if (!selected || selected.chord !== source.chord || selected.start !== source.start || selected.end !== source.end ||
      at < 0 || at > text.length) return null;
  const lyric = lineAt(text, at);
  if (lineKind(lyric.row) !== "text" || !parseAnchors(lyric.row).lyrics.trim()) return null;
  const blanked = text.slice(0, source.start) + " ".repeat(source.end - source.start) + text.slice(source.end);
  return insertAnchor(blanked, at, source.chord);
}

export function insertAnchor(text: string, at: number, chord: string): { text: string; caret: number } | null {
  if (!validWriterChord(chord) || at < 0 || at > text.length) return null;
  const { row, col } = lineAt(text, at);
  if (lineKind(row) !== "text" || parseAnchors(row).anchors.some(a => col > a.start && col < a.end)) return null;
  const token = `[${chord}]`;
  return { text: text.slice(0, at) + token + text.slice(at), caret: at + token.length };
}

export function detachAnchorLine(text: string, at: number): { text: string; caret: number } | null {
  const { row, start, end } = lineAt(text, at);
  const pair = alignedAnchors(row);
  if (!pair || !pair.chords) return null;
  const replacement = pair.chords + "\n" + pair.lyrics;
  return { text: text.slice(0, start) + replacement + text.slice(end), caret: start + replacement.length };
}

export function writerKeyHint(text: string) {
  const symbols = text.split("\n").flatMap(row => {
    if (lineKind(row) === "section") return [];
    if (lineKind(row) === "chords") return row.replace(/[|:]/g, " ").trim().split(/\s+/).filter(validWriterChord);
    return parseAnchors(row).anchors.map(a => a.chord);
  }).map(s => s.replace(/♭/g, "b").replace(/♯/g, "#"));
  if (!symbols.length) return null;
  const guess = inferKey({ sections: [{ id: "writer", label: "Song", lines: [{ chords: symbols.join(" "), lyrics: "" }] }], chordSymbols: [] });
  if (!guess) return null;
  return { ...guess, tentative: new Set(symbols).size < 3 || guess.confidence < 0.15 };
}

export function lineKind(line: string): "chords" | "section" | "text" {
  const trimmed = line.trim();
  if (sectionLabel(trimmed)) return "section";
  const tokens = trimmed.replace(/[|:]/g, " ").trim().split(/\s+/);
  if (tokens.some(t => t.length <= 32 && CHORD.test(t)) && tokens.every(t =>
    (t.length <= 32 && CHORD.test(t)) || /^(?:x\d+|:\d*|\/|%|N\.?C\.?)$/i.test(t))) return "chords";
  return "text";
}

export function draftTitle(draft: Draft): string {
  return draft.text.split("\n").filter(line => lineKind(line) === "text").map(line => parseAnchors(line).lyrics).find(line => line.trim())?.trim().slice(0, 80) ||
    "Untitled song";
}

/** Only the explicit new-chart conversion interprets the raw draft.
 * It never removes any text from the source draft. */
export function draftToScore(draft: Draft): Score {
  const sections: ChordChartSection[] = [];
  let current: ChordChartSection | undefined;
  const section = () => current ??= {
    id: uuid(), label: "Song", lines: [],
  };
  const finish = () => {
    if (current) sections.push(current);
    current = undefined;
  };
  const rows = draft.text.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const kind = lineKind(row);
    if (kind === "section") {
      finish();
      current = { id: uuid(), label: sectionLabel(row)!, lines: [] };
    } else if (kind === "chords") {
      const next = rows[i + 1];
      if (next !== undefined && next.trim() && lineKind(next) === "text" && !parseAnchors(next).anchors.length) {
        section().lines.push({ chords: row, lyrics: next });
        i++;
      } else section().lines.push({ chords: row, lyrics: "" });
    } else {
      const pair = alignedAnchors(row);
      if (!pair) throw new Error("Anchored chords overlap in the chart conversion.");
      section().lines.push(pair);
    }
  }
  finish();
  return ScoreSchema.parse({
    id: uuid(),
    title: draftTitle(draft),
    measures: 1,
    sections,
  });
}

export function chartFile(draft: Draft): string {
  return JSON.stringify({ version: 1, score: draftToScore(draft) }, null, 2);
}
