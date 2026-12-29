import { v4 as uuid } from "uuid";
import { ScoreSchema, type Score, type ChordChartSection } from "./schema";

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
const CHORD = /^[A-G][#b♯♭]?(?:(?:maj|min|m|M|dim|aug|sus|add|omit|no|alt|ø|°|\+|-|[#b♯♭]?\d|[()])*)?(?:\/[A-G][#b♯♭]?)?$/;
const SECTION = /^(?:\[(?:verse|chorus|bridge|intro|outro|pre[- ]?chorus|post[- ]?chorus|refrain|instrumental|solo|tag|interlude)(?:\s+\d+)?\]|(?:verse|chorus|bridge|intro|outro|pre[- ]?chorus|post[- ]?chorus|refrain|instrumental|solo|tag|interlude)(?:\s+\d+)?:)$/i;

export function lineKind(line: string): "chords" | "section" | "text" {
  const trimmed = line.trim();
  if (SECTION.test(trimmed)) return "section";
  const tokens = trimmed.replace(/\|/g, " ").trim().split(/\s+/);
  if (tokens.some(t => t.length <= 32 && CHORD.test(t)) && tokens.every(t =>
    (t.length <= 32 && CHORD.test(t)) || /^(?:x\d+|:\d*|\/|%|N\.?C\.?)$/i.test(t))) return "chords";
  return "text";
}

export function draftTitle(draft: Draft): string {
  return draft.text.split("\n").find(line => line.trim() && lineKind(line) === "text")?.trim().slice(0, 80) ||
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
      current = { id: uuid(), label: row.trim().replace(/^\[|\]$|:$/g, ""), lines: [] };
    } else if (kind === "chords") {
      const next = rows[i + 1];
      if (next !== undefined && next.trim() && lineKind(next) === "text") {
        section().lines.push({ chords: row, lyrics: next });
        i++;
      } else section().lines.push({ chords: row, lyrics: "" });
    } else section().lines.push({ chords: "", lyrics: row });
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
