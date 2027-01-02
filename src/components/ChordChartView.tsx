"use client";

import { PerformSectionRehearsalNotes } from "@/components/PerformRehearsalNotes";

import { Fragment, useState, useRef, useEffect, useMemo } from "react";
import { Score, ChordChartSection, ScorePatch, Riff } from "@/lib/schema";
import { RiffChipRow } from "@/components/RiffChip";
import { inferKey } from "@/lib/key-inference";
import { recordEditTrace, traceEditingKey } from "@/lib/edit-trace";

/** Shared empty index — a fresh Map per render would defeat memoization. */
const EMPTY_RIFF_LINES: Map<number, Riff[]> = new Map();

/** Display labels for the section navMark enum. Keep concise so they fit
 *  in a badge next to the section header. */
const NAV_MARK_LABELS: Record<string, string> = {
  segno: "Segno 𝄋",
  coda: "Coda 𝄌",
  "to-coda": "To Coda",
  fine: "Fine",
  "d.c.": "D.C.",
  "d.s.": "D.S.",
  "d.c. al fine": "D.C. al Fine",
  "d.s. al fine": "D.S. al Fine",
  "d.c. al coda": "D.C. al Coda",
  "d.s. al coda": "D.S. al Coda",
};
import { useScoreStore, TEXT_FONT_STACKS, TextFont } from "@/store/score-store";

type ChartFont = "mono" | TextFont;
const CHART_FONT_STACKS: Record<ChartFont, string> = {
  mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  ...TEXT_FONT_STACKS,
};
const CHART_FONT_LABELS: Record<ChartFont, string> = {
  mono: "Monospace",
  georgia: "Georgia",
  palatino: "Palatino",
  garamond: "Garamond",
  times: "Times",
  helvetica: "Helvetica",
  noto: "Noto Serif",
  handwritten: "Handwritten",
};

type LabelPosition = "above" | "left" | "right";
type EditMode = "lyrics" | "chords" | "bars";
import {
  findTokenAtColumn,
  expandTabs,
  tokenizeChordLine,
  setChordAtColumn,
  findNextWordStartCol,
  findPrevWordStartCol,
  findWordAt,
  rangeCovers,
  toggleRange,
  toggleBarAtColumn,
  ChordToken,
} from "@/lib/chord-line";
import ChordChartContextMenu, { ChordChartContextMenuItem } from "@/components/ChordChartContextMenu";
import { transposeChordLine } from "@/lib/chord-transpose";

interface ChordChartViewProps {
  score: Score;
  bassReviewHighlight?: {sectionId:string; message:string}|null;
  onClearBassHighlight?: ()=>void;
  onOpenBassReview?: ()=>void;
  /** When true, hides editor chrome (style/print controls, "+ Add Section",
   *  context menus) and disables click-to-edit. PerformView uses this to
   *  render a read-only, full-bleed view of the chart. */
  performMode?: boolean;
  /** On-screen column count (1 or 2). Only consulted when performMode is on;
   *  defaults to 1. PerformView toggles this for landscape layouts. */
  performColumns?: 1 | 2;
  /** Optional currently-playing bar position from PerformView's auto-scroll
   *  loop. Rendered as a green overlay over the bar's char-column range on
   *  the matching line. `null` = no highlight. */
  activeBar?: { sectionIdx: number; lineIdx: number; startCol: number; endCol: number } | null;
}

interface EditState {
  sectionId: string;
  lineIdx: number;
  /** Current column (changes when user arrow-navigates while editing). */
  col: number;
  initialValue: string;
  /**
   * If the user clicked on an existing chord token, this is its original
   * position. On commit, the original token is cleared first so arrow-moving
   * a chord/bar relocates it rather than duplicating it.
   */
  originalToken?: ChordToken;
}

type ChartCursor = Pick<EditState, "sectionId" | "lineIdx" | "col">;
type ChordPreview = { sectionId: string; lineIdx: number; text: string; col?: number };

/** Text-editing state — editing a whole line's raw text as a textarea. `field`
 *  selects which of the two monospace strings is being edited: "lyrics" (the
 *  default gesture) or "chords" (edit the whole chord line, e.g. to fix a long
 *  solo line that overflows into the second print column). */
interface TextEditState {
  sectionId: string;
  lineIdx: number;
  field: "lyrics" | "chords";
}

/** One placement algorithm for the on-chart draft and the committed edit. */
function placeEditedChord(chords: string, editing: EditState, newChord: string, nudge = 0) {
  const placeCol = Math.max(0, editing.col + nudge);

  let newChords = chords;
  if (editing.originalToken && nudge === 0) {
    // Editing in place must not run collision avoidance: a bar is allowed
    // directly beside a chord (|Am). Merely visiting it must never move it.
    newChords = setChordAtColumn(newChords, editing.originalToken.start, newChord);
  } else if (editing.originalToken) {
    newChords = setChordAtColumn(newChords, editing.originalToken.start, "");
  }
  let placedCol = placeCol;
  if (newChord !== "" && (!editing.originalToken || nudge !== 0)) {
    // Don't clobber a different token (e.g. a bar line) sitting at the
    // target column. If the destination is already occupied by something
    // other than the token we're moving, slide the placement to right
    // after that token so a moved chord lands adjacent to a bar instead
    // of replacing it.
    let targetCol = placeCol;
    const slack = newChord === "|" ? 0 : 1;
    let collision = findTokenAtColumn(newChords, targetCol, slack);
    while (collision) {
      targetCol = collision.start + collision.len + (collision.text === "|" || newChord === "|" ? 0 : 1);
      collision = findTokenAtColumn(newChords, targetCol, slack);
    }
    newChords = setChordAtColumn(newChords, targetCol, newChord);
    placedCol = targetCol;
  }
  return { newChords, placedCol };
}

/**
 * Render a section as a sequence of paired chord/lyric lines in monospace.
 * Column N of the chord line visually sits above column N of the lyric line —
 * that's how the user (or AI) places a chord change above a specific syllable.
 *
 * Click any character (chord or lyric) → input opens at that column. While
 * editing, arrow keys nudge the position. Enter commits, Esc cancels, empty
 * Enter deletes the chord at that column. Editing an existing chord moves it
 * (the original column is cleared on commit), so re-positioning a bar line
 * works the same way as adding one.
 */
function SectionBlock({
  section,
  onLineClick,
  onLineDoubleClick,
  onLineContextMenu,
  editing,
  cursor,
  onLineFocus,
  onLineKeyDown,
  textEditing,
  chordPreview,
  onChordTextDraft,
  onTextCommit,
  onTextCancel,
  onAddLine,
  onLabelCommit,
  onHeaderContextMenu,
  showDivider,
  labelPosition,
  headerFont,
  chartFont,
  activeBarInSection,
  riffsByLine,
  onOpenRiff,
  performMode,
  bassReviewMessage, onClearBassHighlight, onOpenBassReview,
}: {
  section: ChordChartSection;
  bassReviewMessage?: string;
  onClearBassHighlight?: ()=>void;
  onOpenBassReview?: ()=>void;
  onLineClick: (sectionId: string, lineIdx: number, col: number) => void;
  onLineDoubleClick: (sectionId: string, lineIdx: number, field?: "lyrics" | "chords") => void;
  onLineContextMenu: (sectionId: string, lineIdx: number, col: number, clientX: number, clientY: number) => void;
  /** Riffs anchored to this section, keyed by line index. */
  riffsByLine: Map<number, Riff[]>;
  onOpenRiff: (riff: Riff) => void;
  performMode?: boolean;
  editing: EditState | null;
  cursor: ChartCursor | null;
  onLineFocus: (sectionId: string, lineIdx: number) => void;
  onLineKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, sectionId: string, lineIdx: number) => void;
  textEditing: TextEditState | null;
  chordPreview: ChordPreview | null;
  onChordTextDraft: (text: string) => void;
  onTextCommit: (text: string) => void;
  onTextCancel: () => void;
  onAddLine: (sectionId: string) => void;
  onLabelCommit: (sectionId: string, label: string) => void;
  onHeaderContextMenu: (sectionId: string, clientX: number, clientY: number) => void;
  showDivider: boolean;
  labelPosition: LabelPosition;
  headerFont: TextFont;
  chartFont: ChartFont;
  /** When the auto-scroll playhead is on a bar belonging to THIS section,
   *  this is the line + column range to highlight. null otherwise. */
  activeBarInSection: { lineIdx: number; startCol: number; endCol: number } | null;
}) {
  // Side-label modes use a flex row with the rotated label centered against
  // the section content. Tight gap so the label sits close to the lyrics.
  const isSide = labelPosition === "left" || labelPosition === "right";
  const sectionClass = [
    "mb-8",
    bassReviewMessage ? "ring-2 ring-amber-400/80 rounded-lg print:ring-0" : "",
    isSide ? "flex gap-2 items-center" : "",
    showDivider ? "pb-3 border-b border-gray-800/60" : "",
  ].filter(Boolean).join(" ");

  const navLabel = NAV_MARK_LABELS[section.navMark ?? ""] ?? "";
  const headerBadges = (
    <span className="inline-flex flex-wrap items-baseline gap-2 ml-2 align-baseline text-base">
      {section.endingNumber && (
        <span className="text-xs font-mono text-amber-300 border-2 border-b-0 border-amber-300/80 px-1.5 pt-0.5 leading-tight">
          {section.endingNumber}.
        </span>
      )}
      {section.repeatStart && (
        <span className="text-pink-300" title="Open repeat">𝄆</span>
      )}
      {section.repeatEnd && (
        <span className="text-pink-300" title="End repeat">𝄇</span>
      )}
      {section.navMark && (
        <span className="text-xs font-medium uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-200" title={section.navMark}>
          {navLabel}
        </span>
      )}
    </span>
  );

  const header = (
    <span className="inline-flex items-baseline">
      <EditableSectionHeader
        label={section.label}
        onCommit={(newLabel) => onLabelCommit(section.id, newLabel)}
        onContextMenu={(x, y) => onHeaderContextMenu(section.id, x, y)}
        position={labelPosition}
        font={headerFont}
      />
      {headerBadges}
      {bassReviewMessage && !performMode && <span className="inline-flex items-center gap-1 print-hide ml-2"><button type="button" className="px-2 min-h-11 rounded bg-amber-900/80 text-amber-100 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-amber-300" title={bassReviewMessage} aria-label={`Bass review: ${bassReviewMessage}`} onClick={onOpenBassReview}>Bass review</button><button type="button" aria-label="Clear bass highlight" className="min-h-11 px-2 text-amber-200 text-sm" onClick={onClearBassHighlight}>×</button></span>}
    </span>
  );

  return (
    <section className={sectionClass} data-bass-review-section={section.id} data-rehearsal-section={performMode ? section.id : undefined}
      data-rehearsal-section-label={performMode ? section.label : undefined}>
      {labelPosition === "above" && header}
      {labelPosition === "left" && header}
      <div
        className={`chord-chart-line-body whitespace-pre ${isSide ? "flex-1 min-w-0" : ""}`}
        style={{
          // Chord/lyric lines MUST be monospace — column N of the chord line
          // is meant to visually sit above column N of the lyric line, and
          // that's only true when both lines have equal-width characters.
          // The .chord-chart-line-body class in globals.css enforces this
          // with !important as belt-and-suspenders against any inherited
          // font-family from a wrapper.
          fontFamily: CHART_FONT_STACKS.mono,
          fontSize: "var(--perf-font-size, 0.875rem)",
          lineHeight: "var(--perf-line-height, 1.25)",
          letterSpacing: "var(--perf-letter-spacing, normal)",
        }}
      >
        {performMode&&<PerformSectionRehearsalNotes sectionId={section.id} />}
        {section.lines.map((line, i) => {
          const isEditingThisLine =
            !!editing && editing.sectionId === section.id && editing.lineIdx === i;
          const isTextEditingThisLine =
            !!textEditing && textEditing.sectionId === section.id && textEditing.lineIdx === i;
          const preview = chordPreview?.sectionId === section.id && chordPreview.lineIdx === i ? chordPreview : null;
          const editingChordText = isTextEditingThisLine && textEditing!.field === "chords";
          const highlightCol = isEditingThisLine ? (preview?.col ?? editing!.col)
            : cursor?.sectionId === section.id && cursor.lineIdx === i ? cursor.col : null;
          const markerClasses = [
            line.highlight ? "bg-yellow-300/20 -mx-2 px-2 rounded" : "",
            line.underline ? "border-b-2 border-yellow-400/80" : "",
          ].filter(Boolean).join(" ");
          const isActiveBarLine = !!activeBarInSection && activeBarInSection.lineIdx === i;
          const lineRiffs = riffsByLine.get(i);
          return (
            <Fragment key={i}>
            <div
              className={`mb-2 relative flex items-start gap-2 scroll-mb-24 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${markerClasses}`}
              tabIndex={performMode ? undefined : 0}
              role={performMode ? undefined : "group"}
              aria-label={performMode ? undefined : `${section.label}, line ${i + 1}. Arrow keys select a column; Control plus left or right selects a chord or bar. Enter edits; Delete removes the selected token.`}
              // Mouse focus happens before click. Rebuilding the character
              // spans at that point can swallow the click in Safari.
              onFocus={(e) => {
                if (e.target === e.currentTarget && e.currentTarget.matches(":focus-visible")) {
                  onLineFocus(section.id, i);
                }
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  onLineContextMenu(section.id, i, highlightCol ?? 0, rect.left, rect.bottom);
                } else onLineKeyDown(e, section.id, i);
              }}
              onContextMenu={(e) => {
                if (performMode || e.defaultPrevented) return;
                e.preventDefault();
                onLineContextMenu(section.id, i, highlightCol ?? 0, e.clientX, e.clientY);
              }}
              // Addressable by PerformView's scroll-track-active-bar
              // effect. Uses stable section id (not idx) so reorders
              // don't break the lookup. Lyric-only / blank lines also
              // carry this attribute — cheap, lets future features
              // (e.g. lyrics-line-aware features) reuse the addressing.
              data-bar-line={`${section.id}-${i}`}
            >
              <PrintChordLine chords={line.chords} lyrics={line.lyrics} highlightRanges={line.highlightRanges} underlineRanges={line.underlineRanges} />
              <div className="min-w-0 flex-1 overflow-x-auto">
              {/* Auto-scroll playhead: lights the bar-line `|` character
                  itself (1ch wide at startCol) when this bar is active.
                  Narrow target — no whole-bar tint, no animated slide
                  across intermediate columns that could read as "skipped".
                  Stays out of click handling via pointer-events:none. */}
              {isActiveBarLine && (
                <div
                  className="absolute top-0 bottom-0 bg-green-400/70 rounded-sm pointer-events-none z-0"
                  style={{
                    left: `${activeBarInSection!.startCol}ch`,
                    width: `1ch`,
                  }}
                  aria-hidden
                />
              )}
              {highlightCol !== null && (
                <div
                  className="absolute top-0 bottom-0 w-px bg-pink-400 pointer-events-none z-0"
                  style={{ left: `${highlightCol}ch` }}
                />
              )}
              {editingChordText ? (
                <div data-chord-draft className="text-yellow-300 whitespace-pre min-h-[1em]">
                  {(preview?.text ?? line.chords) || " "}
                </div>
              ) : (
                <ClickableChordLine
                  text={preview?.text ?? line.chords}
                  draft={!!preview}
                  highlightCol={highlightCol}
                  onColumnClick={(col) => onLineClick(section.id, i, col)}
                  onContextMenu={(col, x, y) => onLineContextMenu(section.id, i, col, x, y)}
                />
              )}
              {isTextEditingThisLine && textEditing!.field === "lyrics" ? (
                <EditableLyricLine
                  initialText={line.lyrics}
                  onCommit={onTextCommit}
                  onCancel={onTextCancel}
                />
              ) : line.lyrics ? (
                <ClickableLyricLine
                  text={line.lyrics}
                  highlightCol={highlightCol}
                  highlightRanges={line.highlightRanges}
                  underlineRanges={line.underlineRanges}
                  onColumnClick={(col) => onLineClick(section.id, i, col)}
                  onDoubleClick={() => onLineDoubleClick(section.id, i)}
                  onContextMenu={(col, x, y) => onLineContextMenu(section.id, i, col, x, y)}
                />
              ) : (
                <ClickableEmptyLine
                  onColumnClick={(col) => onLineClick(section.id, i, col)}
                  onDoubleClick={() => onLineDoubleClick(section.id, i)}
                  onContextMenu={(col, x, y) => onLineContextMenu(section.id, i, col, x, y)}
                />
              )}
              {editingChordText && (
                <EditableLyricLine
                  initialText={line.chords}
                  label="Chord line"
                  onDraftChange={onChordTextDraft}
                  onCommit={onTextCommit}
                  onCancel={onTextCancel}
                />
              )}
              </div>
              {!performMode && (
                <div className="flex shrink-0 print:hidden">
                  <button
                    type="button"
                    aria-label={`Edit chords: ${section.label}, line ${i + 1}`}
                    className="min-h-11 px-2 text-xs text-pink-300 hover:bg-white/10 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                    onClick={() => onLineDoubleClick(section.id, i, "chords")}
                  >Edit chords</button>
                  <button
                    type="button"
                    aria-label={`Line actions: ${section.label}, line ${i + 1}`}
                    title="Line actions"
                    className="w-11 h-11 text-gray-400 hover:bg-white/10 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      onLineContextMenu(section.id, i, highlightCol ?? 0, rect.left, rect.bottom);
                    }}
                  >⋯</button>
                </div>
              )}
            </div>
            {lineRiffs?.length ? (
              <RiffChipRow riffs={lineRiffs} onOpen={onOpenRiff} performMode={performMode} />
            ) : null}
            </Fragment>
          );
        })}
        <button
          type="button"
          onClick={() => onAddLine(section.id)}
          className="mt-1 text-xs text-pink-400/60 hover:text-pink-300 px-2 py-0.5 rounded hover:bg-pink-500/10"
        >
          + Add line
        </button>
      </div>
      {labelPosition === "right" && header}
    </section>
  );
}

/**
 * Inline section-header editor. Click the header → it becomes a text input
 * pre-filled with the current label. Enter commits, Esc cancels, blur commits.
 * Dispatches a `set_section_label` patch. Renders in the Real Book handwritten
 * font for a songbook feel, with optional -45° rotation when displayed in
 * side-label mode (label sits in the left margin, content on the right).
 */
/**
 * Inline section-header editor. Renders the label in the chosen font (default
 * handwritten cursive). Supports three placements: above (default), left, or
 * right of the section content. For left/right, the label uses CSS
 * `writing-mode: vertical-rl` so it occupies its rotated bounding box
 * naturally in flex layout — no transform: rotate hacks needed for sizing.
 */
function EditableSectionHeader({
  label,
  onCommit,
  onContextMenu,
  position,
  font,
}: {
  label: string;
  onCommit: (newLabel: string) => void;
  onContextMenu?: (clientX: number, clientY: number) => void;
  position: LabelPosition;
  font: TextFont;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(label);
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);
  // Long-press → section actions (Reflow, Split, …) on iPad. Declared before
  // the early `if (editing)` return so hook order stays stable.
  const { handlers, firedRef } = useLongPress((clientX, clientY) => {
    onContextMenu?.(clientX, clientY);
  });

  useEffect(() => {
    if (editing) {
      setValue(label);
      settledRef.current = false;
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing, label]);

  const isVertical = position === "left" || position === "right";

  const labelStyle: React.CSSProperties = {
    fontFamily: TEXT_FONT_STACKS[font],
    fontSize: "var(--perf-label-font-size, 1.35rem)",
    lineHeight: "var(--perf-line-height, 1.05)",
    letterSpacing: "var(--perf-letter-spacing, 0.02em)",
    ...(isVertical
      ? {
          writingMode: "vertical-rl" as const,
          // For "left", flip 180° so reading direction is upward rather than
          // book-spine downward — feels more natural with the content to the
          // right of it. For "right", the default top-to-bottom reads right.
          transform: position === "left" ? "rotate(180deg)" : "none",
          padding: "2px 0",
        }
      : {}),
  };

  // No `font-semibold` — handwritten typefaces (Marker Felt, Caveat,
  // Bradley Hand) already render with a heavy stylized stroke; adding
  // bold on top makes them look chunky. Let the font's natural weight show.
  const baseClass = "text-pink-300 italic whitespace-nowrap";

  if (editing) {
    const commit = () => {
      if (settledRef.current) return;
      settledRef.current = true;
      const trimmed = value.trim();
      if (trimmed && trimmed !== label) onCommit(trimmed);
      setEditing(false);
    };
    const cancel = () => {
      if (settledRef.current) return;
      settledRef.current = true;
      setValue(label);
      setEditing(false);
    };
    // Always render the editing input upright — vertical inputs are confusing
    // to type into. Snaps back to rotated/vertical after commit.
    return (
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={commit}
        className={`${baseClass} bg-pink-900/30 outline-none ring-2 ring-pink-400 rounded px-1 py-0 w-44`}
        style={{ ...labelStyle, writingMode: "horizontal-tb", transform: "none" }}
        autoComplete="off"
        spellCheck={false}
      />
    );
  }

  return (
    <h3
      className={`${baseClass} cursor-text hover:text-pink-200 select-none [-webkit-touch-callout:none] ${position === "above" ? "inline-block mb-2" : ""}`}
      style={labelStyle}
      onClick={() => { if (!firedRef.current) setEditing(true); }}
      onContextMenu={(e) => {
        if (!onContextMenu) return;
        e.preventDefault();
        onContextMenu(e.clientX, e.clientY);
      }}
      title="Click to rename. Right-click / long-press for section actions (Reflow, Split, …)."
      {...handlers}
    >
      {label}
    </h3>
  );
}

/**
 * Inline lyric-text editor. Replaces the lyric line with a textarea pre-filled
 * with the current text. Pressing Enter inserts a newline (so committing a
 * multi-line value splits the section line into N consecutive lines). Esc
 * cancels, Cmd/Ctrl+Enter or blur commits.
 */
function EditableLyricLine({
  initialText,
  label = "Line text",
  onDraftChange,
  onCommit,
  onCancel,
}: {
  initialText: string;
  label?: string;
  onDraftChange?: (text: string) => void;
  onCommit: (text: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialText);
  const ref = useRef<HTMLTextAreaElement>(null);
  const settledRef = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const commit = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onCommit(value);
  };
  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onCancel();
  };

  // Auto-grow the textarea to fit its content (line count).
  const rows = Math.max(1, value.split("\n").length);

  return (
    <div>
    <textarea
      aria-label={label}
      ref={ref}
      value={value}
      rows={rows}
      onChange={(e) => {
        setValue(e.target.value);
        onDraftChange?.(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          commit();
        }
        // Plain Enter inserts a newline (default textarea behavior) — that's
        // how the user splits one section line into multiple.
      }}
      onBlur={commit}
      className="w-full bg-pink-900/20 text-white text-sm rounded px-1 outline-none ring-2 ring-pink-400/50 resize-none whitespace-pre leading-tight"
      style={{ fontFamily: "inherit" }}
      spellCheck={false}
    />
    <div className="flex items-center gap-2 whitespace-normal text-xs text-gray-400">
      <span>Select any part of this line to replace or delete it.</span>
      <button type="button" className="min-h-11 px-2 text-blue-300" onPointerDown={(e) => e.preventDefault()} onClick={commit}>Done</button>
      <button type="button" className="min-h-11 px-2" onPointerDown={(e) => e.preventDefault()} onClick={cancel}>Cancel</button>
    </div>
    </div>
  );
}

/**
 * Render a monospace text line and split a single character at `highlightCol`
 * into its own span so the active column gets a background highlight + bold
 * weight — both common monospace fonts preserve glyph width when bolded so
 * the columns of surrounding text stay aligned.
 */
function HighlightedText({
  text,
  highlightCol,
  baseClass,
}: {
  text: string;
  highlightCol: number | null;
  baseClass: string;
}) {
  if (highlightCol === null) {
    return <>{text || " "}</>;
  }
  const before = text.slice(0, highlightCol).padEnd(highlightCol, " ");
  const target = text[highlightCol] ?? " ";
  const after = text.slice(highlightCol + 1);
  return (
    <>
      <span>{before}</span>
      <span className={`${baseClass} font-bold bg-pink-500/30`}>{target}</span>
      <span>{after}</span>
    </>
  );
}

/** Pair chord and lyric columns for print. Word groups wrap together at the
 * actual paper width; exceptionally long words wrap between paired columns. */
function PrintChordLine({ chords, lyrics, highlightRanges, underlineRanges }: {
  chords: string;
  lyrics: string;
  highlightRanges?: ReadonlyArray<readonly [number, number]>;
  underlineRanges?: ReadonlyArray<readonly [number, number]>;
}) {
  const length = Math.max(chords.length, lyrics.length, 1);
  const groups: number[][] = [];
  let group: number[] = [];
  for (let col = 0; col < length; col++) {
    group.push(col);
    const lyricBoundary = !lyrics[col] || /\s/.test(lyrics[col]);
    const chordBoundary = !chords[col] || /\s/.test(chords[col]) || !chords[col + 1] || /\s/.test(chords[col + 1]);
    if ((lyricBoundary && chordBoundary) || col === length - 1) {
      groups.push(group);
      group = [];
    }
  }
  return (
    <div className="print-chord-line" aria-hidden="true">
      {groups.map((cols, i) => (
        <span className="print-pair-word" key={i}>
          {cols.map(col => (
            <span className="print-pair-char" key={col} data-print-col={col}>
              <span className="print-pair-chord">{chords[col] ?? " "}</span>
              <span className={[
                highlightRanges?.some(([start, end]) => col >= start && col < end) ? "bg-yellow-300/30" : "",
                underlineRanges?.some(([start, end]) => col >= start && col < end) ? "border-b-2 border-yellow-400/80" : "",
              ].filter(Boolean).join(" ")}>{lyrics[col] ?? " "}</span>
            </span>
          ))}
        </span>
      ))}
    </div>
  );
}

/** Render a lyric line with per-character marker spans. Each character's
 *  state combines: optional cursor highlight, optional in-highlight-range,
 *  optional in-underline-range. Adjacent chars with identical state are
 *  grouped into one <span> so the DOM stays small. */
function MarkedLyricText({
  text,
  highlightCol,
  highlightRanges,
  underlineRanges,
}: {
  text: string;
  highlightCol: number | null;
  highlightRanges?: ReadonlyArray<readonly [number, number]>;
  underlineRanges?: ReadonlyArray<readonly [number, number]>;
}) {
  if (text.length === 0) return <>{" "}</>;
  const inRange = (
    ranges: ReadonlyArray<readonly [number, number]> | undefined,
    col: number,
  ) => !!ranges && ranges.some(([s, e]) => col >= s && col < e);

  // Build per-char state, then group runs.
  type State = { hl: boolean; ul: boolean; cursor: boolean };
  const stateAt = (i: number): State => ({
    hl: inRange(highlightRanges, i),
    ul: inRange(underlineRanges, i),
    cursor: i === highlightCol,
  });
  const sameState = (a: State, b: State) =>
    a.hl === b.hl && a.ul === b.ul && a.cursor === b.cursor;

  const segments: Array<{ start: number; end: number; state: State }> = [];
  let curState = stateAt(0);
  let curStart = 0;
  for (let i = 1; i <= text.length; i++) {
    const next = i < text.length ? stateAt(i) : null;
    if (next === null || !sameState(next, curState)) {
      segments.push({ start: curStart, end: i, state: curState });
      if (next) {
        curState = next;
        curStart = i;
      }
    }
  }

  return (
    <>
      {segments.map(({ start, end, state }, idx) => {
        const cls: string[] = [];
        if (state.hl) cls.push("bg-yellow-300/30 rounded-[2px]");
        if (state.ul) cls.push("border-b-2 border-yellow-400/80");
        if (state.cursor) cls.push("text-pink-200 font-bold bg-pink-500/30");
        const segText = text.slice(start, end);
        return cls.length === 0 ? (
          <span key={idx}>{segText}</span>
        ) : (
          <span key={idx} className={cls.join(" ")}>{segText}</span>
        );
      })}
    </>
  );
}

/**
 * Compute the click column from clientX. Measures the inline `<span>` that
 * contains the text — NOT the outer block `<div>`, which stretches to the
 * full container width and would yield a wildly inflated char width that
 * pushes click positions to the left of where the user clicked.
 */
function columnFromClick(
  textSpan: HTMLSpanElement,
  text: string,
  clientX: number,
): number {
  const rect = textSpan.getBoundingClientRect();
  const sample = window.getComputedStyle(textSpan);
  const fontSizePx = parseFloat(sample.fontSize) || 14;
  // Highlighting an empty column can add padding to the rendered text. Use
  // that actual length or subsequent clicks drift away from their columns.
  const renderedLength = textSpan.textContent?.length ?? text.length;
  const charWidth =
    renderedLength > 0 ? rect.width / renderedLength : fontSizePx * 0.6;
  // Anchor to the span's left edge so clicks past the end of the text still
  // resolve to a column past the last character (chord can land in the void
  // beyond the lyric — useful for instrumental tags or end-of-line bar lines).
  return Math.max(0, Math.floor((clientX - rect.left) / Math.max(charWidth, 1)));
}

/**
 * Long-press → context menu, so iPad (no right-click) can reach the line and
 * section menus (Reflow, Split, Edit chord line, …). Fires after `ms` of a
 * stationary touch; ignores mouse (which uses right-click) and cancels if the
 * finger moves (that's a scroll). The returned `firedRef` lets an element's
 * onClick bail out of its tap action when a long-press just fired.
 */
function useLongPress(onLongPress: (clientX: number, clientY: number) => void, ms = 450) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  const clear = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  };
  const handlers = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      firedRef.current = false;
      const { clientX, clientY } = e;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      startRef.current = { x: clientX, y: clientY };
      timerRef.current = window.setTimeout(() => {
        firedRef.current = true;
        timerRef.current = null;
        onLongPress(clientX, clientY);
      }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = startRef.current;
      if (!s) return;
      if (Math.abs(e.clientX - s.x) > 10 || Math.abs(e.clientY - s.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
  };
  return { handlers, firedRef };
}

function ClickableChordLine({
  text,
  highlightCol,
  draft,
  onColumnClick,
  onContextMenu,
  children,
}: {
  text: string;
  draft?: boolean;
  highlightCol: number | null;
  onColumnClick: (col: number) => void;
  onContextMenu: (col: number, clientX: number, clientY: number) => void;
  children?: React.ReactNode;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const { handlers, firedRef } = useLongPress((clientX, clientY) => {
    const span = spanRef.current;
    if (span) onContextMenu(columnFromClick(span, text, clientX), clientX, clientY);
  });
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (firedRef.current) return;
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const span = spanRef.current;
    if (!span) return;
    onColumnClick(columnFromClick(span, text, e.clientX));
  };
  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const span = spanRef.current;
    if (!span) return;
    onContextMenu(columnFromClick(span, text, e.clientX), e.clientX, e.clientY);
  };
  return (
    <div
      className="text-yellow-300 whitespace-pre min-h-[1em] relative cursor-text hover:bg-white/5 select-none [-webkit-touch-callout:none]"
      data-chord-draft={draft ? "" : undefined}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      {...handlers}
    >
      <span ref={spanRef}>
        <HighlightedText text={text} highlightCol={highlightCol} baseClass="text-pink-200" />
      </span>
      {children}
    </div>
  );
}

function ClickableLyricLine({
  text,
  highlightCol,
  highlightRanges,
  underlineRanges,
  onColumnClick,
  onDoubleClick,
  onContextMenu,
}: {
  text: string;
  highlightCol: number | null;
  highlightRanges?: ReadonlyArray<readonly [number, number]>;
  underlineRanges?: ReadonlyArray<readonly [number, number]>;
  onColumnClick: (col: number) => void;
  onDoubleClick: () => void;
  onContextMenu: (col: number, clientX: number, clientY: number) => void;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const { handlers, firedRef } = useLongPress((clientX, clientY) => {
    const span = spanRef.current;
    if (span) onContextMenu(columnFromClick(span, text, clientX), clientX, clientY);
  });
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (firedRef.current || e.detail >= 2) return;
    const span = spanRef.current;
    if (!span) return;
    onColumnClick(columnFromClick(span, text, e.clientX));
  };
  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const span = spanRef.current;
    if (!span) return;
    onContextMenu(columnFromClick(span, text, e.clientX), e.clientX, e.clientY);
  };
  return (
    <div
      className="text-gray-100 whitespace-pre cursor-text hover:bg-white/5 select-none [-webkit-touch-callout:none]"
      onClick={handleClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={handleContextMenu}
      title="Tap: chord. Double-click: edit text. Right-click / long-press: line menu."
      {...handlers}
    >
      <span ref={spanRef}>
        <MarkedLyricText
          text={text}
          highlightCol={highlightCol}
          highlightRanges={highlightRanges}
          underlineRanges={underlineRanges}
        />
      </span>
    </div>
  );
}

function ClickableEmptyLine({
  onColumnClick,
  onDoubleClick,
  onContextMenu,
}: {
  onColumnClick: (col: number) => void;
  onDoubleClick: () => void;
  onContextMenu: (col: number, clientX: number, clientY: number) => void;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const { handlers, firedRef } = useLongPress((clientX, clientY) => {
    const span = spanRef.current;
    if (span) onContextMenu(columnFromClick(span, "", clientX), clientX, clientY);
  });
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (firedRef.current || e.detail >= 2) return;
    const span = spanRef.current;
    if (!span) return;
    onColumnClick(columnFromClick(span, "", e.clientX));
  };
  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const span = spanRef.current;
    if (!span) return;
    onContextMenu(columnFromClick(span, "", e.clientX), e.clientX, e.clientY);
  };
  return (
    <div
      className="text-gray-500 whitespace-pre cursor-text hover:bg-white/5 italic min-h-[1em] select-none [-webkit-touch-callout:none]"
      onClick={handleClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={handleContextMenu}
      title="Tap: chord. Double-click: add lyric text. Right-click / long-press: line menu."
      {...handlers}
    >
      <span ref={spanRef}>{" "}</span>
    </div>
  );
}

type SubmitMode = "close" | "blur" | "next-word" | "prev-word" | "next-token" | "prev-token" | "next-line" | "prev-line" | "step-left" | "step-right";

/**
 * Tracks how many vertical pixels the on-screen keyboard occupies, so a
 * fixed-bottom bar can sit just ABOVE the iOS keyboard instead of behind it.
 * Uses the VisualViewport API; returns 0 on desktop / when unsupported.
 */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const update = () =>
      setInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
}

/**
 * Docked chord-entry bar. In Chords mode, tapping a lyric column opens this bar pinned
 * just above the on-screen keyboard — never clipped off the right edge like the
 * old floating popover on a narrow iPad. Keyboard contract mirrors the old
 * inline input:
 *   - Enter / Done   → commit and close
 *   - Tab / ›        → commit and jump to the NEXT word
 *   - Shift+Tab / ‹  → commit and jump to the PREVIOUS word
 *   - Ctrl+←/→       → previous/next existing chord or bar (across lines)
 *   - ↑/↓            → previous/next line at the same column
 *   - Esc            → cancel
 *   - blur           → commit nonempty changes; cancel an empty edit
 * Empty submit deletes the chord at that column. The parent keys this component
 * by the editing position, so advancing words remounts it (fresh focus/value).
 */
function ChordEntryBar({
  initialValue,
  wordLabel,
  onDraftChange,
  onSubmit,
  onCancel,
}: {
  initialValue: string;
  wordLabel: string;
  onDraftChange: (text: string) => void;
  onSubmit: (newChord: string, mode: SubmitMode) => void;
  onCancel: (restoreFocus?: boolean) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const submittedRef = useRef(false);
  const keyboardInset = useKeyboardInset();

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  // Guard against double-fire (Done's click + the input's blur). Each word
  // advance remounts a fresh instance, so this ref is per-position.
  const submit = (mode: SubmitMode) => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    // Only an explicit Enter/Done on an empty field deletes. Navigation and
    // focus changes preserve the existing token when the draft is empty.
    onSubmit(value.trim() || (mode === "close" ? "" : initialValue), mode);
  };
  const cancel = (restoreFocus = true) => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    onCancel(restoreFocus);
  };

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      submit(e.key === "ArrowLeft" ? "prev-token" : "next-token");
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      submit(e.key === "ArrowUp" ? "prev-line" : "next-line");
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      submit("close");
    } else if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      submit(e.shiftKey ? "prev-word" : "next-word");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.altKey || e.metaKey)) {
      // Alt/⌥+←/→ (⌘ too, for keyboards where ⌥+arrow is taken): commit the
      // chord and re-open one COLUMN over — i.e. nudge the chord along the
      // line. This is how you move a chord that landed on the wrong syllable.
      // Unmodified ←/→ deliberately falls through so it still moves the text
      // caret inside the input.
      e.preventDefault();
      e.stopPropagation();
      submit(e.key === "ArrowLeft" ? "step-left" : "step-right");
    }
  };

  // Keep focus on the input when a bar button is tapped — pointerdown would
  // otherwise blur it and fire the blur-commit before the button's onClick.
  const keepFocus = (e: React.PointerEvent) => e.preventDefault();
  // min-h/min-w meet the 44px touch target from docs/ui-guidelines.md.
  const stepBtn =
    "px-3 min-w-[44px] min-h-[44px] rounded bg-[#0f0f1f] border border-gray-700 text-gray-200 text-xl leading-none shrink-0 hover:bg-[#22223a] active:bg-[#2a2a44]";
  const nudgeBtn =
    "px-3 min-w-[44px] min-h-[44px] rounded bg-[#0f0f1f] border border-pink-500/40 text-pink-200 text-base leading-none shrink-0 hover:bg-[#22223a] active:bg-[#2a2a44]";

  return (
    <div
      className="fixed left-0 right-0 z-[80] print-hide flex items-center gap-2 px-3 py-2 bg-[#1a1a2e] border-t border-pink-500/50 shadow-[0_-6px_16px_rgba(0,0,0,0.5)]"
      style={{ bottom: keyboardInset, paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))" }}
    >
      {/* Hidden below sm: the four step/nudge buttons need the width more than
          the caption does on a phone. */}
      <span className="hidden sm:block text-xs text-gray-400 shrink-0 max-w-[22%] truncate">
        {wordLabel ? `Chord over “${wordLabel}”` : "Add chord"}
      </span>
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          onDraftChange(e.target.value);
        }}
        onKeyDown={handleKey}
        // A blank input only deletes when the user explicitly presses Enter
        // or Done. Tapping elsewhere must not erase the selected chord.
        onBlur={() => value.trim() ? submit("blur") : cancel(false)}
        // text-base (16px) stops iOS Safari from auto-zooming the page on focus.
        className="flex-1 min-w-0 bg-[#0f0f1f] text-yellow-200 outline-none ring-2 ring-pink-400 rounded px-3 py-2 text-base"
        style={{ fontFamily: "inherit" }}
        placeholder="e.g. G, Am7, D/F#"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label="Chord"
      />
      {/* Nudge the chord one column along the line — the touch equivalent of
          Alt+←/→, and the only way to move a chord on an iPad soft keyboard.
          Pink to distinguish "move this chord" from the gray "go to another
          word" buttons beside them. */}
      <button
        type="button"
        onPointerDown={keepFocus}
        onClick={() => submit("step-left")}
        className={nudgeBtn}
        title="Move this chord one column left (Alt+←)"
        aria-label="Move chord left one column"
      >
        &#9664;
      </button>
      <button
        type="button"
        onPointerDown={keepFocus}
        onClick={() => submit("step-right")}
        className={nudgeBtn}
        title="Move this chord one column right (Alt+→)"
        aria-label="Move chord right one column"
      >
        &#9654;
      </button>
      <button type="button" onPointerDown={keepFocus} onClick={() => submit("prev-word")} className={stepBtn} title="Previous word (Shift+Tab)" aria-label="Previous word">
        &#8249;
      </button>
      <button type="button" onPointerDown={keepFocus} onClick={() => submit("next-word")} className={stepBtn} title="Next word (Tab)" aria-label="Next word">
        &#8250;
      </button>
      <button
        type="button"
        onPointerDown={keepFocus}
        onClick={() => submit("close")}
        className="px-4 py-2 rounded bg-pink-600 hover:bg-pink-500 active:bg-pink-700 text-white text-sm font-medium shrink-0"
      >
        Done
      </button>
    </div>
  );
}

interface ContextMenuState {
  sectionId: string;
  lineIdx: number;
  col: number;
  x: number;
  y: number;
}

interface HeaderContextMenuState {
  sectionId: string;
  x: number;
  y: number;
}

export default function ChordChartView({ score, performMode = false, performColumns = 1, activeBar = null, bassReviewHighlight, onClearBassHighlight, onOpenBassReview }: ChordChartViewProps) {
  const applyPatches = useScoreStore((s) => s.applyPatches);
  const setUIState = useScoreStore((s) => s.setUIState);
  const [editing, setEditing] = useState<EditState | null>(null);
  const [cursor, setCursor] = useState<ChartCursor | null>(null);
  const [editSession, setEditSession] = useState(0);
  const [textEditing, setTextEditing] = useState<TextEditState | null>(null);
  const [chordDraft, setChordDraft] = useState<{
    scoreId: string; edit: EditState | TextEditState; text: string;
  } | null>(null);
  useEffect(() => {
    if (editing && !performMode) recordEditTrace("open-chord");
  }, [editing, performMode]);
  useEffect(() => {
    if (textEditing && !performMode) recordEditTrace(textEditing.field === "chords" ? "open-chord-row" : "open-lyrics");
  }, [textEditing, performMode]);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [headerContextMenu, setHeaderContextMenu] = useState<HeaderContextMenuState | null>(null);
  // Edit mode drives what a single tap does — the iPad-friendly replacement
  // for the old single-tap-chord / double-tap-text guessing (double-tap is
  // unreliable on touch). "lyrics": tap a line to edit its words. "chords":
  // tap a lyric column to put a chord there. "bars": tap to place/remove a "|".
  const [editMode, setEditMode] = useState<EditMode>("chords");
  // Switching mode cancels any in-progress edit so a stale input doesn't
  // commit into the wrong line/mode.
  const changeEditMode = (m: EditMode) => {
    setEditing(null);
    setTextEditing(null);
    setEditMode(m);
  };

  // While entering a chord, keep the active line visible above the docked
  // entry bar (which covers the bottom of the chart / sits above the keyboard).
  useEffect(() => {
    const active = editing ?? cursor;
    if (!active || typeof document === "undefined") return;
    const el = document.querySelector(
      `[data-bar-line="${CSS.escape(`${active.sectionId}-${active.lineIdx}`)}"]`
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [editing, cursor]);
  // Print density toggles. Each adds a CSS class that's only consulted by
  // @media print rules — no on-screen effect. Persisted in component state
  // (not the score) so toggling them doesn't show as a revision.
  const [printIncludeTiming, setPrintIncludeTiming] = useState(false);
  const [printNoTitle, setPrintNoTitle] = useState(false);
  const [printColumns, setPrintColumns] = useState<1 | 2>(2);
  const [printFontSize, setPrintFontSize] = useState(10);   // pt
  const [printLineHeight, setPrintLineHeight] = useState(1.15);
  const [printLetterSpacing, setPrintLetterSpacing] = useState(0);  // em
  const [printSectionGap, setPrintSectionGap] = useState(12);  // pt
  // Style preferences (apply to both screen + print).
  const [sectionDividers, setSectionDividers] = useState(false);
  const [labelPosition, setLabelPosition] = useState<LabelPosition>("above");
  const [headerFont, setHeaderFont] = useState<TextFont>("handwritten");
  const [chartFont, setChartFont] = useState<ChartFont>("mono");

  const sectionMap = new Map(score.sections.map(s => [s.id, s]));

  const focusLine = (target: ChartCursor) => {
    setCursor(target);
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(
        `[data-bar-line="${CSS.escape(`${target.sectionId}-${target.lineIdx}`)}"]`,
      )?.focus({ preventScroll: true });
    });
  };

  const navigationTarget = (
    from: ChartCursor, direction: -1 | 1, kind: "token" | "line", updatedChords?: string,
  ): ChartCursor | null => {
    const rows = score.sections.flatMap(s => s.lines.map((line, lineIdx) => ({
      sectionId: s.id, lineIdx, line,
    })));
    const index = rows.findIndex(r => r.sectionId === from.sectionId && r.lineIdx === from.lineIdx);
    if (index < 0) return null;
    if (kind === "line") {
      const row = rows[index + direction];
      return row ? { sectionId: row.sectionId, lineIdx: row.lineIdx, col: from.col } : null;
    }
    for (let i = index; i >= 0 && i < rows.length; i += direction) {
      const row = rows[i];
      const tokens = tokenizeChordLine(i === index && updatedChords !== undefined ? updatedChords : row.line.chords);
      if (direction === -1) tokens.reverse();
      const token = tokens.find(t => i !== index || (direction === 1 ? t.start > from.col : t.start < from.col));
      if (token) return { sectionId: row.sectionId, lineIdx: row.lineIdx, col: token.start };
    }
    return null;
  };

  const handleLineFocus = (sectionId: string, lineIdx: number) => {
    if (performMode || (cursor?.sectionId === sectionId && cursor.lineIdx === lineIdx)) return;
    const line = sectionMap.get(sectionId)?.lines[lineIdx];
    setCursor({ sectionId, lineIdx, col: tokenizeChordLine(line?.chords ?? "")[0]?.start ?? 0 });
  };

  const handleLineKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, sectionId: string, lineIdx: number) => {
    if (performMode || e.metaKey || e.altKey) return;
    const line = sectionMap.get(sectionId)?.lines[lineIdx];
    if (!line) return;
    const from = cursor?.sectionId === sectionId && cursor.lineIdx === lineIdx
      ? cursor : { sectionId, lineIdx, col: 0 };
    let target: ChartCursor | null = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const direction = e.key === "ArrowLeft" ? -1 : 1;
      target = e.ctrlKey ? navigationTarget(from, direction, "token")
        : { ...from, col: Math.max(0, from.col + direction) };
    } else if (e.ctrlKey) {
      return; // Keep standard Undo/Redo and other application shortcuts.
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      target = navigationTarget(from, e.key === "ArrowUp" ? -1 : 1, "line");
    } else if (e.key === "Home" || e.key === "End") {
      target = { ...from, col: e.key === "Home" ? 0 : Math.max(line.chords.length, line.lyrics.length) };
    } else if (e.key === "Enter") {
      handleLineClick(sectionId, lineIdx, from.col);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      const token = findTokenAtColumn(line.chords, from.col, 0);
      if (token) applyPatches([{
        op: "update_section_line", sectionId, lineIdx,
        chords: setChordAtColumn(line.chords, token.start, ""),
      }]);
    } else if (e.key === "|") {
      const result = toggleBarAtColumn(line.chords, from.col);
      if (result.changed) applyPatches([{ op: "update_section_line", sectionId, lineIdx, chords: result.chords }]);
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (target) focusLine(target);
  };

  // Shift every chord token in every section by `semitones`. Bars and
  // non-chord characters are preserved. Sharp/flat preference follows each
  // token's own flavor (auto) so e.g. "C" → "Db" but "C" with sharp-leaning
  // context stays sharp.
  const transposeAllChords = (semitones: number) => {
    const patches = score.sections.flatMap((section) =>
      section.lines.map((line, lineIdx) => ({
        op: "update_section_line" as const,
        sectionId: section.id,
        lineIdx,
        chords: transposeChordLine(line.chords, semitones, "auto"),
      })),
    );
    if (patches.length > 0) applyPatches(patches);
  };

  // Each section has ONE physical position in the chart, in `score.sections`
  // order. The `form` field stays as playback metadata only (rendered at the
  // top of the header). If we ordered display by form, "Add section above
  // verse 2" wouldn't have a sensible target when form repeats section IDs,
  // and a newly-added section (not yet in form) would always be appended at
  // the end instead of at the clicked position.
  const displayOrder: ChordChartSection[] = score.sections;
  let chordPreview: ChordPreview | null = null;
  if (!performMode && chordDraft?.scoreId === score.id) {
    if (editing && chordDraft.edit === editing) {
      const line = sectionMap.get(editing.sectionId)?.lines[editing.lineIdx];
      if (line) {
        const { newChords, placedCol } = placeEditedChord(line.chords, editing, chordDraft.text.trim());
        chordPreview = { sectionId: editing.sectionId, lineIdx: editing.lineIdx, text: newChords, col: placedCol };
      }
    } else if (textEditing?.field === "chords" && chordDraft.edit === textEditing) {
      chordPreview = {
        sectionId: textEditing.sectionId, lineIdx: textEditing.lineIdx,
        text: expandTabs(chordDraft.text.replace(/\n/g, " ")),
      };
    }
  }

  const formDisplay = (() => {
    if (!score.form || score.form.length === 0) return null;
    const groups: { id: string; n: number }[] = [];
    for (const id of score.form) {
      const last = groups[groups.length - 1];
      if (last && last.id === id) last.n += 1;
      else groups.push({ id, n: 1 });
    }
    return groups.map(g => (g.n > 1 ? `${g.id}×${g.n}` : g.id)).join(" ");
  })();

  const handleLineClick = (sectionId: string, lineIdx: number, col: number) => {
    if (performMode) return;
    const section = sectionMap.get(sectionId);
    if (!section) return;
    const line = section.lines[lineIdx];
    if (!line) return;
    setCursor({ sectionId, lineIdx, col });

    // Bars mode: tap → toggle bar at this column. Never opens chord entry.
    if (editMode === "bars") {
      const result = toggleBarAtColumn(line.chords, col);
      if (result.changed) {
        applyPatches([{
          op: "update_section_line",
          sectionId,
          lineIdx,
          chords: result.chords,
        }]);
      }
      return;
    }

    // Lyrics mode: a single tap edits the line's text — no double-tap (which
    // iPad mangles as a zoom gesture). On a chord-only line (no lyrics) there's
    // nothing to type as words, so edit the chord line text instead — this is
    // how you fix a long solo/chord line.
    if (editMode === "lyrics") {
      setEditing(null);
      const field = !line.lyrics && line.chords ? "chords" : "lyrics";
      setTextEditing({ sectionId, lineIdx, field });
      return;
    }

    // Chords mode: use the tapped character column so a chord can land on any
    // syllable within a word. Only a tap directly on a chord edits that token;
    // the adjacent lyric column must stay available for a new placement.
    const existing = findTokenAtColumn(line.chords, col, 0);
    setEditSession(s => s + 1);
    setEditing({
      sectionId,
      lineIdx,
      col: existing ? existing.start : col,
      initialValue: existing?.text ?? "",
      originalToken: existing,
    });
  };

  const handleLineDoubleClick = (
    sectionId: string,
    lineIdx: number,
    field: "lyrics" | "chords" = "lyrics",
  ) => {
    if (performMode) return;
    // Cancel any chord-edit in progress before switching to text-edit so the
    // input doesn't write a stale chord on blur.
    setEditing(null);
    setTextEditing({ sectionId, lineIdx, field });
  };

  const handleTextCommit = (newText: string) => {
    if (!textEditing) return;
    const section = sectionMap.get(textEditing.sectionId);
    if (!section) {
      setTextEditing(null);
      return;
    }
    const oldLine = section.lines[textEditing.lineIdx];
    if (!oldLine) {
      setTextEditing(null);
      return;
    }

    // Chord-line text edit: replace the whole chord string in place. Newlines
    // collapse to spaces (a chord overlay is a single line); the patch layer
    // expands tabs. To split a long line, use Reflow / Split from the menu.
    if (textEditing.field === "chords") {
      const nextChords = expandTabs(newText.replace(/\n/g, " "));
      if (nextChords !== oldLine.chords) {
        applyPatches([{
          op: "update_section_line",
          sectionId: textEditing.sectionId,
          lineIdx: textEditing.lineIdx,
          chords: nextChords,
        }]);
      }
      setTextEditing(null);
      return;
    }

    const parts = newText.split("\n");

    // Single-line edit — just update the text in place. Use the fine-grained
    // patch so undo/redo reads cleanly (and so an LLM/CLI caller can do the
    // same).
    if (parts.length === 1) {
      if (parts[0] === oldLine.lyrics) {
        setTextEditing(null);
        return;
      }
      applyPatches([{
        op: "update_section_line",
        sectionId: textEditing.sectionId,
        lineIdx: textEditing.lineIdx,
        lyrics: parts[0],
      }]);
      setTextEditing(null);
      return;
    }

    // Multi-line edit (user pressed Enter inside the textarea) — first part
    // becomes the current line's new lyrics (chord overlay preserved); the
    // rest become new lines inserted after, each with an empty chord line.
    const patches: ScorePatch[] = [{
      op: "update_section_line",
      sectionId: textEditing.sectionId,
      lineIdx: textEditing.lineIdx,
      lyrics: parts[0],
    }];
    parts.slice(1).forEach((p, i) => {
      patches.push({
        op: "add_section_line",
        sectionId: textEditing.sectionId,
        index: textEditing.lineIdx + 1 + i,
        line: { chords: "", lyrics: p },
      });
    });
    applyPatches(patches);
    setTextEditing(null);
  };

  const handleTextCancel = () => { recordEditTrace("cancel"); setTextEditing(null); };

  const handleAddLine = (sectionId: string) => {
    if (performMode) return;
    const section = sectionMap.get(sectionId);
    if (!section) return;
    const newIdx = section.lines.length;
    applyPatches([{
      op: "add_section_line",
      sectionId,
      line: { chords: "", lyrics: "" },
    }]);
    // Open text editor for the new line so the user can immediately type.
    setTextEditing({ sectionId, lineIdx: newIdx, field: "lyrics" });
  };

  const handleLabelCommit = (sectionId: string, label: string) => {
    if (performMode) return;
    applyPatches([{ op: "set_section_label", sectionId, label }]);
  };

  const handleLineContextMenu = (
    sectionId: string,
    lineIdx: number,
    col: number,
    clientX: number,
    clientY: number,
  ) => {
    if (performMode) return;
    setEditing(null);
    setTextEditing(null);
    setContextMenu({ sectionId, lineIdx, col, x: clientX, y: clientY });
  };

  const handleRemoveLine = (sectionId: string, lineIdx: number) => {
    applyPatches([{ op: "remove_section_line", sectionId, lineIdx }]);
  };

  const handleAddLineAt = (sectionId: string, index: number, openEditor: boolean) => {
    applyPatches([{
      op: "add_section_line",
      sectionId,
      index,
      line: { chords: "", lyrics: "" },
    }]);
    if (openEditor) setTextEditing({ sectionId, lineIdx: index, field: "lyrics" });
  };

  const newSectionId = () => {
    let i = score.sections.length + 1;
    while (sectionMap.has(`s${i}`)) i++;
    return `s${i}`;
  };

  const handleAddSection = (atIndex?: number, label = "New Section") => {
    const id = newSectionId();
    applyPatches([{
      op: "add_section",
      index: atIndex,
      section: {
        id,
        label,
        lines: [{ chords: "", lyrics: "" }],
      },
    }]);
  };

  const handleRemoveSection = (sectionId: string) => {
    applyPatches([{ op: "remove_section", sectionId }]);
  };

  const handleHeaderContextMenu = (sectionId: string, x: number, y: number) => {
    if (performMode) return;
    setEditing(null);
    setTextEditing(null);
    setContextMenu(null);
    setHeaderContextMenu({ sectionId, x, y });
  };

  const buildHeaderMenuItems = (ctx: HeaderContextMenuState): ChordChartContextMenuItem[] => {
    const idx = score.sections.findIndex(s => s.id === ctx.sectionId);
    const section = sectionMap.get(ctx.sectionId);
    const setSectionField = (
      field: "repeatStart" | "repeatEnd" | "endingNumber" | "navMark",
      value: boolean | number | string | null,
    ) => {
      applyPatches([{
        op: "update_section",
        sectionId: ctx.sectionId,
        [field]: value,
      } as ScorePatch]);
    };
    return [
      {
        label: "Add section above",
        onClick: () => handleAddSection(idx >= 0 ? idx : undefined),
      },
      {
        label: "Add section below",
        onClick: () => handleAddSection(idx >= 0 ? idx + 1 : undefined),
      },
      // Reorder this section in the printed/edited order.
      {
        divider: true,
        label: "Move section up",
        disabled: idx <= 0,
        onClick: () =>
          applyPatches([{ op: "move_section", sectionId: ctx.sectionId, toIndex: idx - 1 }]),
      },
      {
        label: "Move section down",
        disabled: idx < 0 || idx >= score.sections.length - 1,
        onClick: () =>
          applyPatches([{ op: "move_section", sectionId: ctx.sectionId, toIndex: idx + 1 }]),
      },
      // Repeats — clicking a flag toggles it.
      { divider: true, label: section?.repeatStart ? "Remove start repeat 𝄆" : "Start repeat 𝄆",
        onClick: () => setSectionField("repeatStart", section?.repeatStart ? null : true) },
      { label: section?.repeatEnd ? "Remove end repeat 𝄇" : "End repeat 𝄇",
        onClick: () => setSectionField("repeatEnd", section?.repeatEnd ? null : true) },
      // Volta endings — quick-pick 1/2/clear.
      { label: section?.endingNumber === 1 ? "Clear 1st ending" : "Mark 1st ending",
        onClick: () => setSectionField("endingNumber", section?.endingNumber === 1 ? null : 1) },
      { label: section?.endingNumber === 2 ? "Clear 2nd ending" : "Mark 2nd ending",
        onClick: () => setSectionField("endingNumber", section?.endingNumber === 2 ? null : 2) },
      // Navigation marks — submenu effect via 7 quick-pick items.
      { divider: true, label: section?.navMark === "segno" ? "Remove Segno" : "Set Segno 𝄋",
        onClick: () => setSectionField("navMark", section?.navMark === "segno" ? null : "segno") },
      { label: section?.navMark === "coda" ? "Remove Coda" : "Set Coda 𝄌",
        onClick: () => setSectionField("navMark", section?.navMark === "coda" ? null : "coda") },
      { label: section?.navMark === "to-coda" ? "Remove To Coda" : "Set To Coda",
        onClick: () => setSectionField("navMark", section?.navMark === "to-coda" ? null : "to-coda") },
      { label: section?.navMark === "fine" ? "Remove Fine" : "Set Fine",
        onClick: () => setSectionField("navMark", section?.navMark === "fine" ? null : "fine") },
      { label: section?.navMark === "d.c. al fine" ? "Remove D.C. al Fine" : "Set D.C. al Fine",
        onClick: () => setSectionField("navMark", section?.navMark === "d.c. al fine" ? null : "d.c. al fine") },
      { label: section?.navMark === "d.s. al coda" ? "Remove D.S. al Coda" : "Set D.S. al Coda",
        onClick: () => setSectionField("navMark", section?.navMark === "d.s. al coda" ? null : "d.s. al coda") },
      // Reflow: split each line in this section into chunks of N bars
      // per line. Useful when a long line is overflowing the column
      // (2-col perform mode clips it, 1-col makes the user scroll
      // horizontally). Idempotent — running again on an already-
      // reflowed section is a no-op for conforming lines.
      {
        divider: true,
        label: "Reflow to N bars per line…",
        onClick: () => {
          const raw = window.prompt(
            "Bars per line (1-32):",
            "4",
          );
          if (!raw) return;
          const n = parseInt(raw.trim(), 10);
          if (!Number.isFinite(n) || n < 1 || n > 32) {
            window.alert("Please enter a number between 1 and 32.");
            return;
          }
          applyPatches([{
            op: "reflow_section",
            sectionId: ctx.sectionId,
            barsPerLine: n,
          }]);
        },
      },
      {
        divider: true,
        label: "Delete section",
        destructive: true,
        disabled: score.sections.length <= 1,
        onClick: () => handleRemoveSection(ctx.sectionId),
      },
    ];
  };

  // Build the menu items for a given right-click context.
  const buildMenuItems = (ctx: ContextMenuState): ChordChartContextMenuItem[] => {
    const section = sectionMap.get(ctx.sectionId);
    const lineCount = section?.lines.length ?? 0;
    const line = section?.lines[ctx.lineIdx];
    const word = line ? findWordAt(line.lyrics || "", ctx.col) : null;
    const wordHighlighted = word
      ? line?.highlightRanges?.some(([s, e]) => s === word[0] && e === word[1])
      : false;
    const wordUnderlined = word
      ? line?.underlineRanges?.some(([s, e]) => s === word[0] && e === word[1])
      : false;

    const items: ChordChartContextMenuItem[] = [
      {
        label: "Insert chord here",
        onClick: () => handleLineClick(ctx.sectionId, ctx.lineIdx, ctx.col),
      },
      {
        label: "Edit lyric text",
        onClick: () => handleLineDoubleClick(ctx.sectionId, ctx.lineIdx, "lyrics"),
      },
      {
        label: "Edit chord line (text)",
        onClick: () => handleLineDoubleClick(ctx.sectionId, ctx.lineIdx, "chords"),
      },
      {
        divider: true,
        label: "Add riff here…",
        onClick: () =>
          setUIState({
            riffEditor: { riffId: null, sectionId: ctx.sectionId, lineIdx: ctx.lineIdx },
          }),
      },
    ];

    if (word && line) {
      items.push({
        divider: true,
        label: wordHighlighted ? "Remove highlight from word" : "Highlight word",
        onClick: () =>
          applyPatches([{
            op: "update_section_line",
            sectionId: ctx.sectionId,
            lineIdx: ctx.lineIdx,
            highlightRanges: toggleRange(line.highlightRanges, word),
          }]),
      });
      items.push({
        label: wordUnderlined ? "Remove underline from word" : "Underline word",
        onClick: () =>
          applyPatches([{
            op: "update_section_line",
            sectionId: ctx.sectionId,
            lineIdx: ctx.lineIdx,
            underlineRanges: toggleRange(line.underlineRanges, word),
          }]),
      });
    }

    items.push({
      divider: true,
      label: line?.highlight ? "Un-highlight whole line" : "Highlight whole line",
      onClick: () =>
        applyPatches([{
          op: "update_section_line",
          sectionId: ctx.sectionId,
          lineIdx: ctx.lineIdx,
          highlight: !line?.highlight,
        }]),
    });
    items.push({
      label: line?.underline ? "Un-underline whole line" : "Underline whole line",
      onClick: () =>
        applyPatches([{
          op: "update_section_line",
          sectionId: ctx.sectionId,
          lineIdx: ctx.lineIdx,
          underline: !line?.underline,
        }]),
    });

    items.push({ divider: true, label: "Add line above", onClick: () => handleAddLineAt(ctx.sectionId, ctx.lineIdx, true) });
    items.push({ label: "Add line below", onClick: () => handleAddLineAt(ctx.sectionId, ctx.lineIdx + 1, true) });
    items.push({
      divider: true,
      label: "Split section here (new section starts at this line)",
      // Splitting at line 0 is degenerate (empty original section); the
      // header right-click "Add section above" is the right gesture there.
      disabled: ctx.lineIdx === 0,
      onClick: () => handleSplitSection(ctx.sectionId, ctx.lineIdx),
    });
    items.push({
      label: "Delete line",
      destructive: true,
      disabled: lineCount <= 1,
      onClick: () => handleRemoveLine(ctx.sectionId, ctx.lineIdx),
    });

    return items;
  };

  const handleSplitSection = (sectionId: string, atLineIdx: number) => {
    applyPatches([{
      op: "split_section",
      sectionId,
      atLineIdx,
      newSection: { id: newSectionId(), label: "New Section" },
    }]);
  };

  const handleEditingChange = (newChord: string | null, mode: SubmitMode) => {
    if (!editing) {
      setEditing(null);
      return;
    }
    if (newChord === null) {
      // Cancel — no patch
      recordEditTrace("cancel");
      setEditing(null);
      if (mode !== "blur") focusLine(editing);
      return;
    }

    const section = sectionMap.get(editing.sectionId);
    if (!section) {
      setEditing(null);
      return;
    }
    const line = section.lines[editing.lineIdx];
    if (!line) {
      setEditing(null);
      return;
    }

    // Alt+←/→ (and the ◀ ▶ buttons) NUDGE the chord: it gets written one
    // column over from where it currently sits, rather than back at its own
    // column. Everything else writes at the current editing column.
    const nudge = mode === "step-left" ? -1 : mode === "step-right" ? 1 : 0;
    const { newChords, placedCol } = placeEditedChord(line.chords, editing, newChord, nudge);

    if (newChords !== line.chords) {
      applyPatches([{
        op: "update_section_line",
        sectionId: editing.sectionId,
        lineIdx: editing.lineIdx,
        chords: newChords,
      }]);
    }

    setCursor({ sectionId: editing.sectionId, lineIdx: editing.lineIdx, col: placedCol });
    if (mode === "close" || mode === "blur") {
      setEditing(null);
      if (mode === "close") focusLine({ ...editing, col: placedCol });
      return;
    }

    setEditSession(s => s + 1);

    // Nudge: re-anchor directly on the chord we just moved and keep the input
    // open on it, so repeated Alt+← walks it along the line.
    //
    // This must NOT go through findTokenAtColumn the way the word-step path
    // below does: that helper matches with `slack = 1`, so asking it for the
    // token at the neighbouring column returns the chord we just placed and
    // snaps the anchor back to its old start. The chord would then never
    // actually move — which is exactly how this regressed.
    if (nudge !== 0) {
      setEditing({
        sectionId: editing.sectionId,
        lineIdx: editing.lineIdx,
        col: placedCol,
        initialValue: newChord,
        originalToken:
          newChord === ""
            ? undefined
            : { start: placedCol, len: newChord.length, text: newChord },
      });
      return;
    }

    // Tab / Shift+Tab → next/previous word. Re-open the chord input at the
    // new position so editing stays on the keyboard.
    const tokenOrLine = mode === "next-token" || mode === "prev-token" || mode === "next-line" || mode === "prev-line";
    const wordTarget = tokenOrLine ? null : findNextEditingTarget(
      section, editing.lineIdx, editing.col, mode === "next-word" ? "forward" : "backward",
    );
    const target = tokenOrLine
      ? navigationTarget(editing, mode === "next-token" || mode === "next-line" ? 1 : -1,
        mode === "next-line" || mode === "prev-line" ? "line" : "token", newChords)
      : wordTarget ? { ...wordTarget, sectionId: editing.sectionId } : null;
    if (!target) {
      setEditing(null);
      focusLine(editing);
      return;
    }
    const targetSection = sectionMap.get(target.sectionId)!;
    const targetLine = target.sectionId === editing.sectionId && target.lineIdx === editing.lineIdx
      ? { ...targetSection.lines[target.lineIdx], chords: newChords }
      : targetSection.lines[target.lineIdx];
    const existing = findTokenAtColumn(targetLine.chords, target.col, 0);
    setEditing({
      sectionId: target.sectionId,
      lineIdx: target.lineIdx,
      col: existing ? existing.start : target.col,
      initialValue: existing?.text ?? "",
      originalToken: existing,
    });
  };

  /**
   * Walk forward/backward through the section's lyric lines to find the next
   * word start. Hops to subsequent (or prior) lines when the current line has
   * no more words. Returns null if there's nothing left to land on.
   */
  function findNextEditingTarget(
    section: ChordChartSection,
    fromLineIdx: number,
    fromCol: number,
    direction: "forward" | "backward",
  ): { lineIdx: number; col: number } | null {
    const step = direction === "forward" ? 1 : -1;
    // Try the current line first
    const cur = section.lines[fromLineIdx];
    if (cur) {
      const col = direction === "forward"
        ? findNextWordStartCol(cur.lyrics, fromCol)
        : findPrevWordStartCol(cur.lyrics, fromCol);
      if (col !== null) return { lineIdx: fromLineIdx, col };
    }
    // Otherwise hop lines until we find one with a usable word
    for (let li = fromLineIdx + step; li >= 0 && li < section.lines.length; li += step) {
      const line = section.lines[li];
      if (!line.lyrics) continue;
      const col = direction === "forward"
        ? findNextWordStartCol(line.lyrics, -1)
        : findPrevWordStartCol(line.lyrics, line.lyrics.length);
      if (col !== null) return { lineIdx: li, col };
    }
    return null;
  }

  const printClass = [
    "chord-chart",
    !printIncludeTiming ? "chord-chart-print-no-timing" : "",
    printNoTitle ? "chord-chart-print-no-title" : "",
  ].filter(Boolean).join(" ");

  const printVars: React.CSSProperties = {
    // CSS custom properties consumed only by @media print rules in globals.css.
    // Setting them on the wrapper keeps them scoped to this chart.
    ["--print-cols" as never]: printColumns,
    ["--print-font-size" as never]: `${printFontSize}pt`,
    ["--print-line-height" as never]: printLineHeight,
    ["--print-letter-spacing" as never]: `${printLetterSpacing}em`,
    ["--print-section-gap" as never]: `${printSectionGap}pt`,
  };

  // The parent owns vertical scrolling in both Edit and Perform so the
  // sibling annotation layer shares this chart's content coordinates.
  // chord-chart-perform tightens section gaps in the perform CSS layer.
  // Riffs indexed by section, then by line, so each SectionBlock gets an O(1)
  // lookup instead of scanning the whole riff list per line.
  const riffsBySection = useMemo(() => {
    const bySection = new Map<string, Map<number, Riff[]>>();
    for (const riff of score.riffs ?? []) {
      const sectionId = riff.anchor.sectionId;
      if (!sectionId) continue; // orphaned — surfaced in the riff list, not inline
      let byLine = bySection.get(sectionId);
      if (!byLine) { byLine = new Map(); bySection.set(sectionId, byLine); }
      const list = byLine.get(riff.anchor.lineIdx);
      if (list) list.push(riff);
      else byLine.set(riff.anchor.lineIdx, [riff]);
    }
    return bySection;
  }, [score.riffs]);

  const handleOpenRiff = (riff: Riff) => setUIState({ openRiffId: riff.id });

  const performColsClass = performMode && performColumns === 2 ? "perform-cols-2" : "";
  const wrapperClass = performMode
    ? `${printClass} chord-chart-perform ${performColsClass} w-full bg-[#0f0f1f] text-gray-100 px-6 pt-2 pb-4 font-sans`
    : `${printClass} w-full bg-[#0f0f1f] text-gray-100 p-8 font-sans`;

  return (
    <div
      className={wrapperClass}
      style={printVars}
      onPointerDownCapture={performMode ? undefined : (e) => {
        if (!(e.target instanceof Element)) return;
        const type = e.pointerType === "touch" ? "touch" : e.pointerType === "pen" ? "pen" : "mouse";
        const region = e.target.closest("input,textarea") ? "editor"
          : e.target.closest("button,select,label") ? "control" : "chart";
        recordEditTrace(`${type}-${region}`);
      }}
      onKeyDownCapture={performMode ? undefined : (e) => {
        if (e.nativeEvent.isComposing) return;
        const event = traceEditingKey(e.key, e.altKey || e.ctrlKey || e.metaKey || e.shiftKey);
        if (event) recordEditTrace(event);
      }}

    >
      {/* Style + print controls — on-screen only (hidden via .print-hide). */}
      {!performMode && (
      <div className="print-hide flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-400 mb-3 select-none">
        {/* Edit-mode toggle: what a single tap does. Replaces the fragile
            single-tap-chord / double-tap-text guess (double-tap ≈ zoom on iPad). */}
        <div
          className="inline-flex items-stretch rounded-lg border border-gray-700 overflow-hidden"
          role="group"
          aria-label="Edit mode"
        >
          {([
            ["lyrics", "Lyrics", "Tap a line to edit its words"],
            ["chords", "Chords", "Tap a character to place a chord there"],
            ["bars", "| Bars", "Tap to place or remove a bar (|)"],
          ] as const).map(([mode, label, tip]) => (
            <button
              key={mode}
              type="button"
              onClick={() => changeEditMode(mode)}
              aria-pressed={editMode === mode}
              title={tip}
              className={`px-4 py-2 text-sm transition-colors ${
                editMode === mode
                  ? "bg-pink-500/30 text-pink-100 font-medium"
                  : "bg-[#1a1a2e] text-gray-300 hover:bg-[#22223a]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Transpose: shift every chord token in every section by ±1
         * semitone. Sharp/flat preference follows the input's own
         * accidental flavor per token (auto). For a key-aware shift the
         * user can edit the score's keySignature separately. */}
        <div className="inline-flex items-center gap-0.5 ml-1" title="Transpose all chords">
          <button
            type="button"
            onClick={() => transposeAllChords(-1)}
            className="px-1.5 py-0.5 rounded border bg-[#1a1a2e] border-gray-700 text-gray-300 hover:bg-[#22223a]"
            aria-label="Transpose down a half-step"
          >
            ♭
          </button>
          <span className="text-[10px] uppercase tracking-wider px-1 text-gray-500">Trans</span>
          <button
            type="button"
            onClick={() => transposeAllChords(+1)}
            className="px-1.5 py-0.5 rounded border bg-[#1a1a2e] border-gray-700 text-gray-300 hover:bg-[#22223a]"
            aria-label="Transpose up a half-step"
          >
            ♯
          </button>
        </div>

        <span className="font-semibold uppercase tracking-wider">Style:</span>

        <label className="inline-flex items-center gap-1">
          <span>Labels</span>
          <select
            value={labelPosition}
            onChange={(e) => setLabelPosition(e.target.value as LabelPosition)}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1.5 py-0.5 text-xs text-gray-200"
          >
            <option value="above">above</option>
            <option value="left">left</option>
            <option value="right">right</option>
          </select>
        </label>

        <label className="inline-flex items-center gap-1">
          <span>Header font</span>
          <select
            value={headerFont}
            onChange={(e) => setHeaderFont(e.target.value as TextFont)}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1.5 py-0.5 text-xs text-gray-200"
          >
            {(Object.entries(TEXT_FONT_STACKS) as [TextFont, string][]).map(([key]) => (
              <option key={key} value={key}>{CHART_FONT_LABELS[key]}</option>
            ))}
          </select>
        </label>

        <label className="inline-flex items-center gap-1 cursor-pointer hover:text-gray-200">
          <input type="checkbox" checked={sectionDividers} onChange={(e) => setSectionDividers(e.target.checked)} className="accent-pink-400" />
          <span>Dividers</span>
        </label>

        <span className="text-gray-700">|</span>
        <span className="font-semibold uppercase tracking-wider">Print:</span>
        <label className="inline-flex items-center gap-1">
          <span>Cols</span>
          <select
            value={printColumns}
            onChange={(e) => setPrintColumns(Number(e.target.value) as 1 | 2)}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1.5 py-0.5 text-xs text-gray-200"
          >
            <option value={1}>1</option>
            <option value={2}>2</option>
          </select>
        </label>
        <label className="inline-flex items-center gap-1" title="Font size (pt)">
          <span>Size</span>
          <input
            type="number"
            min={6}
            max={18}
            step={0.5}
            value={printFontSize}
            onChange={(e) => setPrintFontSize(Number(e.target.value))}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1 py-0.5 text-xs text-gray-200 w-12"
          />
          <span className="text-gray-600">pt</span>
        </label>
        <label className="inline-flex items-center gap-1" title="Line height (leading) — multiplier of font size">
          <span>Lead</span>
          <input
            type="number"
            min={0.85}
            max={1.8}
            step={0.05}
            value={printLineHeight}
            onChange={(e) => setPrintLineHeight(Number(e.target.value))}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1 py-0.5 text-xs text-gray-200 w-14"
          />
        </label>
        <label className="inline-flex items-center gap-1" title="Letter spacing (kerning) in em">
          <span>Kern</span>
          <input
            type="number"
            min={-0.05}
            max={0.2}
            step={0.005}
            value={printLetterSpacing}
            onChange={(e) => setPrintLetterSpacing(Number(e.target.value))}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1 py-0.5 text-xs text-gray-200 w-14"
          />
          <span className="text-gray-600">em</span>
        </label>
        <label className="inline-flex items-center gap-1" title="Vertical gap between sections (pt)">
          <span>Gap</span>
          <input
            type="number"
            min={0}
            max={36}
            step={1}
            value={printSectionGap}
            onChange={(e) => setPrintSectionGap(Number(e.target.value))}
            className="bg-[#1a1a2e] border border-gray-700 rounded px-1 py-0.5 text-xs text-gray-200 w-12"
          />
          <span className="text-gray-600">pt</span>
        </label>
        <label className="inline-flex items-center gap-1 cursor-pointer hover:text-gray-200">
          <input type="checkbox" checked={printIncludeTiming} onChange={(e) => setPrintIncludeTiming(e.target.checked)} className="accent-pink-400" />
          <span>Include key, tempo &amp; time</span>
        </label>
        <label className="inline-flex items-center gap-1 cursor-pointer hover:text-gray-200">
          <input type="checkbox" checked={printNoTitle} onChange={(e) => setPrintNoTitle(e.target.checked)} className="accent-pink-400" />
          <span>Hide title</span>
        </label>
      </div>
      )}
      {!performMode && (
      <header className="mb-6 pb-4 border-b border-gray-700">
        <h1 className="text-3xl font-bold text-white">{score.title || "Untitled"}</h1>
        {score.composer && <p className="text-gray-400 mt-1">{score.composer}</p>}
        <div className="text-sm text-gray-500 mt-2 flex gap-4 flex-wrap">
          <span className="chart-timing-meta">{score.timeSignature}</span>
          <span className="chart-timing-meta">{score.tempo} bpm</span>
          <span className="chart-timing-meta inline-flex items-center gap-1.5">
            Key of {score.keySignature}
            {(() => {
              const guess = inferKey(score);
              if (!guess || guess.key === score.keySignature) return null;
              return (
                <button
                  type="button"
                  onClick={() => applyPatches([{ op: "set_key_signature", value: guess.key }])}
                  title={guess.confidence < 0.15
                    ? `The chords fit more than one key; best guess is ${guess.key}`
                    : `The chords look like ${guess.key} — click to set`}
                  className="px-1.5 py-0.5 rounded border border-gray-700 bg-[#1a1a2e] text-gray-300 hover:bg-[#22223a] text-xs"
                >
                  {guess.key}?
                </button>
              );
            })()}
          </span>
          {formDisplay && <span>Form: {formDisplay}</span>}
        </div>
        <p className="text-xs text-gray-500 mt-2 italic">
          <strong>Click a lyric character</strong>: add/edit a chord at that column ({" "}
          <code className="text-pink-300">D</code>,{" "}
          <code className="text-pink-300">Am7</code>) or bar line ({" "}
          <code className="text-pink-300">|</code>).
          <strong> Tab</strong>: commit and jump to the next word.
          <strong> Shift+Tab</strong>: previous word.{" "}
          <strong>Option+←/→</strong> (Alt+←/→ on Win), or the{" "}
          <span className="text-pink-300">◀ ▶</span> buttons: move the chord one
          column. Plain ←/→ moves the text caret. <strong>Enter</strong>: commit and
          return to the line. <strong>Esc</strong>: cancel and return to the line. Empty + Enter deletes.{" "}
          <strong>Ctrl+←/→</strong>: select the previous/next chord or bar.
          <strong> ↑/↓</strong>: previous/next line. With the line focused,
          <strong> ←/→</strong>: select a column; <strong>Delete/Backspace</strong>: remove its chord or bar;
          <strong> Enter</strong>: edit; <strong>|</strong>: toggle a bar. <strong>Cmd/Ctrl+Z</strong>: undo.{" "}
          <strong>Double-click</strong> a lyric to edit (Enter splits line).{" "}
          <strong>Right-click</strong> a line for the line menu.{" "}
          <strong>Click</strong> a section header to rename.
        </p>
      </header>
      )}

      {displayOrder.length === 0 ? (
        <div className="space-y-3">
          <p className="text-gray-500 italic">
            No chord chart yet. Try asking the AI:{" "}
            <code className="bg-gray-900 px-2 py-0.5 rounded text-pink-300 mx-1">
              paste lyrics — no notation, just lyrics for verse 1: ...
            </code>
            {" "}or start a section manually:
          </p>
          <button
            type="button"
            onClick={() => handleAddSection()}
            className="text-sm text-pink-300 hover:text-white px-3 py-1.5 rounded border border-pink-500/40 hover:bg-pink-500/20 transition-colors"
          >
            + Add Section
          </button>
        </div>
      ) : (
        <>
          {displayOrder.map((section, sIdx) => (
            <SectionBlock
              key={section.id}
              section={section}
              bassReviewMessage={!performMode && bassReviewHighlight?.sectionId===section.id ? bassReviewHighlight.message : undefined}
              onClearBassHighlight={onClearBassHighlight}
              onOpenBassReview={onOpenBassReview}
              riffsByLine={riffsBySection.get(section.id) ?? EMPTY_RIFF_LINES}
              onOpenRiff={handleOpenRiff}
              performMode={performMode}
              onLineClick={handleLineClick}
              onLineDoubleClick={handleLineDoubleClick}
              onLineContextMenu={handleLineContextMenu}
              editing={editing}
              cursor={cursor}
              onLineFocus={handleLineFocus}
              onLineKeyDown={handleLineKeyDown}
              textEditing={textEditing}
              chordPreview={chordPreview}
              onChordTextDraft={(text) => {
                if (!textEditing) return;
                if (chordDraft?.edit !== textEditing) recordEditTrace("preview");
                setChordDraft({ scoreId: score.id, edit: textEditing, text });
              }}
              onTextCommit={handleTextCommit}
              onTextCancel={handleTextCancel}
              onAddLine={handleAddLine}
              onLabelCommit={handleLabelCommit}
              onHeaderContextMenu={handleHeaderContextMenu}
              showDivider={sectionDividers}
              labelPosition={labelPosition}
              headerFont={headerFont}
              chartFont={chartFont}
              activeBarInSection={
                activeBar && activeBar.sectionIdx === sIdx
                  ? { lineIdx: activeBar.lineIdx, startCol: activeBar.startCol, endCol: activeBar.endCol }
                  : null
              }
            />
          ))}
          {!performMode && (
          <div className="mt-6 pt-4 border-t border-gray-800">
            <button
              type="button"
              onClick={() => handleAddSection()}
              className="text-sm text-pink-300 hover:text-white px-4 py-2 rounded-md border border-pink-500/40 hover:bg-pink-500/20 transition-colors font-semibold"
            >
              + Add Section
            </button>
          </div>
          )}
        </>
      )}
      {contextMenu && (
        <ChordChartContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={buildMenuItems(contextMenu)}
          onClose={() => setContextMenu(null)}
        />
      )}
      {headerContextMenu && (
        <ChordChartContextMenu
          x={headerContextMenu.x}
          y={headerContextMenu.y}
          items={buildHeaderMenuItems(headerContextMenu)}
          onClose={() => setHeaderContextMenu(null)}
        />
      )}
      {/* Docked chord-entry bar (Chords mode). Anchored above the keyboard so
          it's never clipped like a floating popover on a narrow iPad. */}
      {!performMode && editing && (() => {
        const sec = sectionMap.get(editing.sectionId);
        const ln = sec?.lines[editing.lineIdx];
        const word = ln ? findWordAt(ln.lyrics, editing.col) : null;
        const wordLabel = word && ln ? ln.lyrics.slice(word[0], word[1]) : "";
        return (
          <ChordEntryBar
            key={`${editing.sectionId}-${editing.lineIdx}-${editing.col}-${editSession}`}
            initialValue={editing.initialValue}
            wordLabel={wordLabel}
            onDraftChange={(text) => {
              if (chordDraft?.edit !== editing) recordEditTrace("preview");
              setChordDraft({ scoreId: score.id, edit: editing, text });
            }}
            onSubmit={(val, mode) => handleEditingChange(val, mode)}
            onCancel={(restoreFocus = true) => handleEditingChange(null, restoreFocus ? "close" : "blur")}
          />
        );
      })()}
    </div>
  );
}
