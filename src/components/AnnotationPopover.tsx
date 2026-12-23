"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { getAnnotationLabels, saveAnnotationLabel } from "@/lib/annotation-labels";
import type { Annotation } from "@/lib/schema";
import { ANNOTATION_FORMATS, parseAnnotationContent, type AnnotationDraft, type AnnotationKind } from "@/lib/annotation-content";
import AnnotationContent from "./AnnotationContent";

type Color = Annotation["color"];
type Visibility = Annotation["visibility"];

interface AnnotationPopoverProps {
  anchorX: number;
  anchorY: number;
  initial?: Annotation;
  timeSignature?: string;
  onSave: (data: AnnotationDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
}

const COLOR_OPTIONS: { value: Color; bg: string; ring: string }[] = [
  { value: "yellow", bg: "bg-yellow-300", ring: "ring-yellow-500" },
  { value: "blue",   bg: "bg-blue-300",   ring: "ring-blue-500" },
  { value: "pink",   bg: "bg-pink-300",   ring: "ring-pink-500" },
  { value: "green",  bg: "bg-green-300",  ring: "ring-green-500" },
];

export default function AnnotationPopover({
  anchorX,
  anchorY,
  initial,
  timeSignature,
  onSave,
  onDelete,
  onClose,
}: AnnotationPopoverProps) {
  const [kind, setKind] = useState<AnnotationKind>(initial?.kind ?? "text");
  const [drafts, setDrafts] = useState<Partial<Record<AnnotationKind, string>>>(
    () => ({ [initial?.kind ?? "text"]: initial?.text ?? "" }),
  );
  const text = drafts[kind] ?? "";
  const format = ANNOTATION_FORMATS[kind];
  const parsed = useMemo(() => parseAnnotationContent(kind, text, timeSignature), [kind, text, timeSignature]);
  const wideChordPreview = parsed.content?.kind === "chord" && parsed.content.shapes.length > 1;
  const [color, setColor] = useState<Color>(initial?.color ?? "yellow");
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? "shared");
  const [label, setLabel] = useState(initial?.label ?? "");
  const [labels, setLabels] = useState(getAnnotationLabels);
  const [newLabelMode, setNewLabelMode] = useState(false);
  const [newLabelText, setNewLabelText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [onClose]);

  const handleSave = () => {
    if (!parsed.content) return;
    onSave({ kind, text: text.trim(), color, visibility, label });
  };

  const handleNewLabel = () => {
    const trimmed = newLabelText.trim();
    if (!trimmed) { setNewLabelMode(false); return; }
    saveAnnotationLabel(trimmed);
    setLabels(getAnnotationLabels());
    setLabel(trimmed);
    setNewLabelMode(false);
    setNewLabelText("");
  };

  // Clamp position so popover stays within the score container
  const leftPct = Math.min(Math.max(anchorX * 100, 20), 80);
  const topPct = anchorY * 100;
  const above = topPct > 40;

  // The popover lives INSIDE AnnotationLayer's DOM tree. The layer listens
  // on pointerdown/pointerup (not click) for tap-to-create. Without
  // stopping pointer events here, clicking Save / Delete / Cancel / a
  // color swatch — or even tapping the backdrop to dismiss — would also
  // fire the layer's "create a new annotation here" handler, since
  // pointer events fire BEFORE click. (Bug: tapping Delete used to spawn
  // a fresh annotation at the Delete-button position.)
  const stopPointer = (e: React.PointerEvent | React.MouseEvent) => e.stopPropagation();

  return (
    <>
      {/* Backdrop */}
      <div
        className="absolute inset-0 z-40"
        style={{ pointerEvents: "auto" }}
        onClick={onClose}
        onPointerDown={stopPointer}
        onPointerUp={stopPointer}
      />

      {/* Popover */}
      <div
        className={`absolute z-50 bg-white text-gray-900 rounded-xl shadow-2xl border border-gray-200 ${wideChordPreview ? "w-[440px]" : "w-[340px]"} max-w-[92vw] max-h-[82dvh] overflow-y-auto`}
        role="dialog"
        aria-label={initial ? "Edit annotation" : "Add annotation"}
        style={{
          left: `clamp(min(${wideChordPreview ? 220 : 170}px, 46vw), ${leftPct}%, calc(100% - min(${wideChordPreview ? 220 : 170}px, 46vw)))`,
          top: `${topPct}%`,
          transform: above
            ? "translate(-50%, calc(-100% - 16px))"
            : "translate(-50%, 16px)",
          pointerEvents: "auto",
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={stopPointer}
        onPointerUp={stopPointer}
      >
        {/* Color swatches */}
        <div className="flex items-center gap-2 px-4 pt-4 pb-2">
          {COLOR_OPTIONS.map((c) => (
            <button
              key={c.value}
              type="button"
              onClick={() => setColor(c.value)}
              className={`w-7 h-7 rounded-full ${c.bg} transition-transform ${
                color === c.value ? `ring-2 ring-offset-1 ${c.ring} scale-110` : "hover:scale-110"
              }`}
              title={c.value}
            />
          ))}

          {/* Visibility toggle */}
          <div className="ml-auto flex rounded-lg overflow-hidden border border-gray-200 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => setVisibility("shared")}
              className={`px-2.5 py-1 transition-colors ${
                visibility === "shared"
                  ? "bg-blue-600 text-white"
                  : "bg-white text-gray-500 hover:bg-gray-50"
              }`}
            >
              Shared
            </button>
            <button
              type="button"
              onClick={() => setVisibility("personal")}
              className={`px-2.5 py-1 transition-colors ${
                visibility === "personal"
                  ? "bg-purple-600 text-white"
                  : "bg-white text-gray-500 hover:bg-gray-50"
              }`}
            >
              Personal
            </button>
          </div>
        </div>

        <label className="block px-4 pb-2 text-xs font-medium text-gray-700">
          <span className="sr-only">Annotation type</span>
          <select
            aria-label="Annotation type"
            value={kind}
            onChange={(e) => setKind(e.target.value as AnnotationKind)}
            className="w-full min-h-11 text-base rounded-lg bg-white border border-gray-300 px-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {(Object.keys(ANNOTATION_FORMATS) as AnnotationKind[]).map((key) =>
              <option key={key} value={key}>{ANNOTATION_FORMATS[key].label}</option>,
            )}
          </select>
        </label>
        <div className="px-4 pb-2">
          {format.hint && <p className="mb-1 text-xs text-gray-600">{format.hint}</p>}
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setDrafts({ ...drafts, [kind]: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSave();
            }}
            rows={kind === "tab" ? 4 : kind === "text" ? 3 : 2}
            aria-label={kind === "text" ? "Annotation text" : format.label}
            placeholder={format.placeholder}
            spellCheck={kind === "text"}
            autoCapitalize={kind === "text" ? undefined : "off"}
            className={`w-full ${kind === "tab" ? "font-mono whitespace-pre" : ""} text-base text-gray-900 placeholder-gray-400 border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none`}
          />
          {kind !== "text" && text.trim() && (
            parsed.content ? <div className={`${wideChordPreview ? "max-h-48" : "max-h-24"} overflow-auto rounded border border-gray-200 px-2 py-1`}>
              <AnnotationContent content={parsed.content} />
            </div> : <p className="text-xs text-red-700" role="status">{parsed.error}</p>
          )}
        </div>

        {/* Label row */}
        <div className="px-4 pb-3">
          {newLabelMode ? (
            <div className="flex gap-1">
              <input
                autoFocus
                type="text"
                value={newLabelText}
                onChange={(e) => setNewLabelText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleNewLabel();
                  if (e.key === "Escape") { setNewLabelMode(false); setNewLabelText(""); }
                }}
                placeholder="Label name"
                className="flex-1 text-xs border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={handleNewLabel}
                className="text-xs px-2 py-1 rounded bg-blue-600 text-white hover:bg-blue-700"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => { setNewLabelMode(false); setNewLabelText(""); }}
                className="text-xs px-2 py-1 rounded bg-gray-100 text-gray-600 hover:bg-gray-200"
              >
                Cancel
              </button>
            </div>
          ) : (
            <select
              value={label}
              onChange={(e) => {
                if (e.target.value === "__new__") { setNewLabelMode(true); }
                else setLabel(e.target.value);
              }}
              className="w-full text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-blue-500 bg-white"
            >
              <option value="">No label</option>
              {labels.map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
              <option value="__new__">New label…</option>
            </select>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 pb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={!parsed.content}
            className="flex-1 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors"
          >
            {initial ? "Save" : "Add"}
          </button>
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="py-2 px-3 text-sm text-red-600 hover:bg-red-50 rounded-lg transition-colors"
            >
              Delete
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="py-2 px-3 text-sm text-gray-500 hover:bg-gray-100 rounded-lg transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    </>
  );
}
