"use client";

import { useState, useCallback, useRef } from "react";
import { v4 as uuidv4 } from "uuid";
import { useScoreStore } from "@/store/score-store";
import type { Annotation } from "@/lib/schema";
import AnnotationPopover from "./AnnotationPopover";
import AnnotationContent from "./AnnotationContent";
import { parseAnnotationContent, type AnnotationDraft } from "@/lib/annotation-content";
import { logEvent, scoreTypeOf } from "@/lib/analytics";

type Color = Annotation["color"];

const COLOR_CLASSES: Record<Color, { bg: string; border: string; text: string; tail: string }> = {
  yellow: { bg: "bg-yellow-200", border: "border-yellow-400", text: "text-yellow-900", tail: "#fef08a" },
  blue:   { bg: "bg-blue-200",   border: "border-blue-400",   text: "text-blue-900",   tail: "#bfdbfe" },
  pink:   { bg: "bg-pink-200",   border: "border-pink-400",   text: "text-pink-900",   tail: "#fbcfe8" },
  green:  { bg: "bg-green-200",  border: "border-green-400",  text: "text-green-900",  tail: "#bbf7d0" },
};

// How far the pointer can drift between down and up before we treat it as
// a drag (= scroll) instead of a tap (= place annotation). Generous enough
// to forgive trembling fingers on touch devices but tight enough that any
// real swipe registers as scroll.
const TAP_THRESHOLD_PX = 10;

export default function AnnotationLayer() {
  const score = useScoreStore((s) => s.score);
  const applyPatches = useScoreStore((s) => s.applyPatches);
  const uiState = useScoreStore((s) => s.uiState);

  const annotationMode = uiState.annotationMode;
  const { annotationFilters } = uiState;
  const annotations: Annotation[] = score?.annotations ?? [];

  const [pendingAnchor, setPendingAnchor] = useState<{ x: number; y: number } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Track the start of a pointer interaction to distinguish a tap (place
  // annotation) from a drag (scroll). Without this, every touch on the
  // overlay opens a popover and scrolling on iPad/touch devices breaks.
  const pointerStart = useRef<{ x: number; y: number } | null>(null);

  // Drag-to-move state for repositioning an existing bubble. Live during
  // the gesture; on pointer-up either commits an update_annotation patch
  // (if the bubble moved) or falls through to opening the editor (tap).
  // Ref-not-state because the pointer-event handlers need to read the
  // current values synchronously without re-render churn.
  const dragState = useRef<{
    id: string;
    startClientX: number;
    startClientY: number;
    baseAnchorX: number;
    baseAnchorY: number;
    layerRect: DOMRect;
    moved: boolean;
  } | null>(null);
  // Visual feedback during drag — re-rendered when dragOffset changes.
  // Stored in fraction-of-container-size so it composes with anchorX/Y.
  const [dragVisual, setDragVisual] = useState<{
    id: string;
    dx: number;
    dy: number;
  } | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);

  const editingAnnotation = editingId
    ? annotations.find((a) => a.id === editingId) ?? null
    : null;

  const filteredAnnotations = annotations.filter((ann) => {
    if (annotationFilters.hideInPerformance) return false;
    if (ann.visibility === "shared" && !annotationFilters.showShared) return false;
    if (ann.visibility === "personal" && !annotationFilters.showPersonal) return false;
    if (annotationFilters.hiddenLabels.includes(ann.label)) return false;
    return true;
  });

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!annotationMode) return;
      // Don't capture pointer events when starting on an existing bubble —
      // its own handler will fire on click.
      if ((e.target as HTMLElement).closest("[data-annotation-bubble]")) {
        pointerStart.current = null;
        return;
      }
      pointerStart.current = { x: e.clientX, y: e.clientY };
    },
    [annotationMode],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!annotationMode) return;
      const start = pointerStart.current;
      pointerStart.current = null;
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      // If the pointer moved more than the tap threshold, this was a scroll
      // gesture — leave it alone so the parent's overflow-auto can handle it.
      if (Math.abs(dx) > TAP_THRESHOLD_PX || Math.abs(dy) > TAP_THRESHOLD_PX) return;
      if ((e.target as HTMLElement).closest("[data-annotation-bubble]")) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const x = (e.clientX - rect.left) / rect.width;
      const y = (e.clientY - rect.top) / rect.height;
      setPendingAnchor({ x, y });
      setEditingId(null);
    },
    [annotationMode],
  );

  // Bubble pointer handlers — drive both tap-to-edit and drag-to-move.
  // pointerdown captures pointer so the drag continues even if the finger
  // slides off the bubble onto another element (critical on iPad).
  const handleBubblePointerDown = (e: React.PointerEvent, ann: Annotation) => {
    e.stopPropagation();
    if (!annotationMode) return;
    const layer = layerRef.current;
    if (!layer) return;
    const rect = layer.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    dragState.current = {
      id: ann.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      baseAnchorX: ann.anchorX,
      baseAnchorY: ann.anchorY,
      layerRect: rect,
      moved: false,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleBubblePointerMove = (e: React.PointerEvent) => {
    const drag = dragState.current;
    if (!drag) return;
    const dxPx = e.clientX - drag.startClientX;
    const dyPx = e.clientY - drag.startClientY;
    if (!drag.moved && Math.abs(dxPx) <= TAP_THRESHOLD_PX && Math.abs(dyPx) <= TAP_THRESHOLD_PX) {
      return; // still inside the tap-threshold, no visual movement yet
    }
    drag.moved = true;
    setDragVisual({
      id: drag.id,
      dx: dxPx / drag.layerRect.width,
      dy: dyPx / drag.layerRect.height,
    });
  };

  const handleBubblePointerUp = (e: React.PointerEvent, ann: Annotation) => {
    e.stopPropagation();
    const drag = dragState.current;
    dragState.current = null;
    setDragVisual(null);
    if (!drag) {
      // No drag started (e.g. annotationMode was off on pointerdown) —
      // treat as a plain tap to open the editor.
      setEditingId(ann.id);
      setPendingAnchor(null);
      return;
    }
    if (!drag.moved) {
      // Pure tap inside the threshold — open editor.
      setEditingId(ann.id);
      setPendingAnchor(null);
      return;
    }
    // Commit the move. Clamp to [0,1] so the bubble can't end up off-canvas.
    const newX = Math.max(0, Math.min(1, drag.baseAnchorX + (e.clientX - drag.startClientX) / drag.layerRect.width));
    const newY = Math.max(0, Math.min(1, drag.baseAnchorY + (e.clientY - drag.startClientY) / drag.layerRect.height));
    logEvent({ event: "annotation_edit", scoreType: scoreTypeOf(score) });
    applyPatches([{ op: "update_annotation", id: drag.id, updates: { anchorX: newX, anchorY: newY } }]);
  };

  const handleCreate = (data: AnnotationDraft) => {
    if (!pendingAnchor) return;
    logEvent({ event: "annotation_create", scoreType: scoreTypeOf(score) });
    applyPatches([{
      op: "add_annotation",
      annotation: {
        id: uuidv4(),
        anchorX: pendingAnchor.x,
        anchorY: pendingAnchor.y,
        ...data,
        createdAt: Date.now(),
      },
    }]);
    setPendingAnchor(null);
  };

  const handleUpdate = (
    id: string,
    updates: AnnotationDraft
  ) => {
    logEvent({ event: "annotation_edit", scoreType: scoreTypeOf(score) });
    applyPatches([{ op: "update_annotation", id, updates }]);
    setEditingId(null);
  };

  const handleDelete = (id: string) => {
    logEvent({ event: "annotation_delete", scoreType: scoreTypeOf(score) });
    applyPatches([{ op: "remove_annotation", id }]);
    setEditingId(null);
  };

  const handleClose = () => {
    setPendingAnchor(null);
    setEditingId(null);
  };

  if (!score) return null;

  // The layer must NOT eat scroll gestures. We set touch-action: pan-y so
  // touch swipes always reach the parent's scroll handler; only single-tap
  // (caught via pointerup with no movement) creates an annotation. When
  // annotation mode is off, the layer is fully transparent to interaction.
  const layerStyle: React.CSSProperties = {
    pointerEvents: annotationMode ? "auto" : "none",
    touchAction: annotationMode ? "pan-x pan-y" : "auto",
  };

  return (
    <div
      ref={layerRef}
      className={`absolute inset-0 ${annotationMode ? "cursor-crosshair" : ""}`}
      style={layerStyle}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {/* Annotation bubbles */}
      {filteredAnnotations.map((ann) => {
        const cls = COLOR_CLASSES[ann.color] ?? COLOR_CLASSES.yellow;
        const content = parseAnnotationContent(ann.kind ?? "text", ann.text, score.timeSignature).content;
        const isTab = content?.kind === "tab";
        const multipleChords = content?.kind === "chord" && content.shapes.length > 1;
        // Visual offset while a drag is in progress for THIS bubble. The
        // anchor on the model doesn't change until pointer-up; we just
        // shift the bubble in screen space so the user sees it follow
        // their finger.
        const isDragging = dragVisual?.id === ann.id;
        const dragShiftX = isDragging ? dragVisual.dx * 100 : 0;
        const dragShiftY = isDragging ? dragVisual.dy * 100 : 0;
        return (
          <div
            key={ann.id}
            data-annotation-bubble="true"
            className="absolute"
            style={{
              left: `calc(${ann.anchorX * 100}% + ${dragShiftX}%)`,
              top: `calc(${ann.anchorY * 100}% + ${dragShiftY}%)`,
              transform: "translate(-50%, calc(-100% - 8px))",
              pointerEvents: "auto",
              zIndex: isDragging ? 20 : 10,
              touchAction: "none",
              opacity: isDragging ? 0.8 : 1,
            }}
            onPointerDown={(e) => handleBubblePointerDown(e, ann)}
            onPointerMove={handleBubblePointerMove}
            onPointerUp={(e) => handleBubblePointerUp(e, ann)}
          >
            <div
              className={`relative rounded-lg border px-2.5 py-1.5 text-xs shadow-md cursor-pointer ${isTab ? "w-max max-w-[min(280px,80vw)]" : multipleChords ? "w-max max-w-[min(440px,80vw)]" : "max-w-[180px]"} min-w-[44px] min-h-[36px] flex flex-col justify-center ${cls.bg} ${cls.border} ${cls.text}`}
              title={ann.text}
            >
              {ann.label && (
                <span className="text-[9px] font-semibold uppercase tracking-wide opacity-60 leading-none mb-0.5">
                  {ann.label}
                </span>
              )}
              <AnnotationContent content={content ?? { kind: "text", text: ann.text }} />
            </div>
            {/* Tail triangle */}
            <div
              className="absolute left-1/2 -translate-x-1/2 top-full"
              style={{
                width: 0,
                height: 0,
                borderLeft: "6px solid transparent",
                borderRight: "6px solid transparent",
                borderTop: `8px solid ${cls.tail}`,
              }}
            />
          </div>
        );
      })}

      {/* New annotation popover */}
      {pendingAnchor && (
        <AnnotationPopover
          anchorX={pendingAnchor.x}
          anchorY={pendingAnchor.y}
          timeSignature={score.timeSignature}
          onSave={handleCreate}
          onClose={handleClose}
        />
      )}

      {/* Edit annotation popover */}
      {editingAnnotation && (
        <AnnotationPopover
          anchorX={editingAnnotation.anchorX}
          anchorY={editingAnnotation.anchorY}
          key={editingAnnotation.id}
          initial={editingAnnotation}
          timeSignature={score.timeSignature}
          onSave={(data) => handleUpdate(editingAnnotation.id, data)}
          onDelete={() => handleDelete(editingAnnotation.id)}
          onClose={handleClose}
        />
      )}
    </div>
  );
}
