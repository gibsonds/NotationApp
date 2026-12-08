"use client";

import { useState, useRef, useEffect } from "react";
import { useScoreStore, ChatMessage, RecordedOperation } from "@/store/score-store";
import { matchBuiltinCommand, BUILTIN_COMMANDS } from "@/lib/transforms";
import { IS_STATIC_EXPORT } from "@/lib/api-availability";
import { getApiKey } from "@/lib/api-key-store";
import type { Score, ScorePatch } from "@/lib/schema";
import {
  requestCreateScore,
  requestReviseScore,
  aiAvailable,
  aiUnavailableMessage,
} from "@/lib/score-client";
import { v4 as uuidv4 } from "uuid";
import { logEvent, scoreTypeOf } from "@/lib/analytics";
import { revisionConversation } from "@/lib/ai-conversation";
import { copySectionChordsCommand } from "@/lib/chart-assistant-commands";

interface PromptPanelProps {
  /** Opens the API Keys (BYOK) modal — supplied by the page so the
   *  no-key prompt has somewhere to send the user. */
  onOpenApiKeys?: () => void;
}

export default function PromptPanel({ onOpenApiKeys }: PromptPanelProps = {}) {
  const [input, setInput] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const {
    messages,
    addMessage,
    isGenerating,
    setIsGenerating,
    setScore,
    setWarnings,
    applyPatches,
    score,
    selection,
    stepEntry,
    lastOperation,
    setLastOperation,
    copySelection,
    pasteAtSelection,
  } = useScoreStore();

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // No-key detection: BYOK first (instant, local), then server env-var
  // default (one fetch). When both are absent we render the prompt to
  // link a key. Static-export builds have no server, so skip the fetch
  // and rely on BYOK alone.
  const [hasByokKey, setHasByokKey] = useState(false);
  const [serverHasDefaultKey, setServerHasDefaultKey] = useState<boolean | null>(IS_STATIC_EXPORT ? false : null);

  useEffect(() => {
    const refreshByok = () => {
      setHasByokKey(!!(getApiKey("anthropic") || getApiKey("openai")));
    };
    refreshByok();
    window.addEventListener("storage", refreshByok);
    window.addEventListener("notation-app-byok-change", refreshByok);
    return () => {
      window.removeEventListener("storage", refreshByok);
      window.removeEventListener("notation-app-byok-change", refreshByok);
    };
  }, []);

  useEffect(() => {
    if (IS_STATIC_EXPORT) return;
    let cancelled = false;
    fetch("/api/llm-status")
      .then((r) => (r.ok ? r.json() : { hasDefaultKey: false }))
      .then((data) => {
        if (!cancelled) setServerHasDefaultKey(!!data?.hasDefaultKey);
      })
      .catch(() => {
        if (!cancelled) setServerHasDefaultKey(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const noKeyAvailable = !hasByokKey && serverHasDefaultKey === false;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isGenerating) return;

    const prompt = input.trim();
    const conversation = revisionConversation(messages, score?.id);
    // Analytics: log only that a message was sent — NEVER the prompt content.
    logEvent({ event: "ai_send", scoreType: scoreTypeOf(score) });
    const userMsg: ChatMessage = {
      id: uuidv4(),
      role: "user",
      content: prompt + (selection ? ` [m${selection.startMeasure}-${selection.endMeasure}]` : ""),
      timestamp: Date.now(),
    };
    addMessage(userMsg);
    setInput("");

    // Check for replay commands
    if (score && lastOperation && isReplayCommand(prompt)) {
      await replayLastOperation();
      return;
    }

    // Match explicit chart edits before requiring a model connection.
    if (score?.sections.length) {
      const result = copySectionChordsCommand(prompt, score.sections);
      if (result) {
        if (result.patches.length) applyPatches(result.patches);
        addMessage({ id: uuidv4(), role: "assistant", content: result.message, timestamp: Date.now() });
        return;
      }
    }

    // Check for built-in commands (deterministic, no AI needed)
    if (score) {
      const builtin = matchBuiltinCommand(prompt);
      if (builtin) {
        // Copy and paste are special — they use store clipboard, not transforms
        if (builtin.name === "copy") {
          const msg = copySelection();
          addMessage({ id: uuidv4(), role: "assistant", content: msg || "Copied.", timestamp: Date.now() });
          return;
        }
        if (builtin.name === "paste") {
          const msg = pasteAtSelection();
          addMessage({ id: uuidv4(), role: "assistant", content: msg || "Pasted.", timestamp: Date.now() });
          return;
        }

        const newScore = builtin.execute(score, selection ?? undefined);
        setScore(newScore);
        setLastOperation({
          prompt,
          type: "builtin",
          builtinCommand: builtin.name,
          selection: selection ?? undefined,
        });
        addMessage({
          id: uuidv4(),
          role: "assistant",
          content: `${builtin.description}${selection ? ` (measures ${selection.startMeasure}-${selection.endMeasure})` : ""}.`,
          timestamp: Date.now(),
        });
        return;
      }
    }

    // AI request — needs either a server-side default key (npm run dev)
    // or a BYOK key in localStorage (static deploy). aiAvailable() covers
    // both. The aiUnavailableMessage steers static-deploy users to enter
    // a key rather than pointing them at local dev.
    if (!aiAvailable()) {
      addMessage({
        id: crypto.randomUUID(),
        role: "assistant",
        content: aiUnavailableMessage(),
        timestamp: Date.now(),
      });
      return;
    }
    setIsGenerating(true);
    try {
      // Build selection context: use explicit selection range, or derive from stepEntry (selected note)
      let effectiveSelection = selection ?? undefined;
      if (!effectiveSelection && stepEntry && score) {
        // Single note selected — create a selection covering its measure+staff
        effectiveSelection = {
          startMeasure: stepEntry.measure,
          endMeasure: stepEntry.measure,
          staffIds: [stepEntry.staffId],
        };
      }
      // Find the specific note at the cursor + surrounding notes for the LLM
      let selectedNoteInfo: string | undefined;
      if (stepEntry && score) {
        const staff = score.staves.find(s => s.id === stepEntry.staffId);
        const voice = staff?.voices.find(v => v.id === stepEntry.voiceId) || staff?.voices[0];
        if (voice) {
          const sorted = voice.notes
            .filter(n => n.pitch !== "rest")
            .sort((a, b) => a.measure - b.measure || a.beat - b.beat);
          const idx = sorted.findIndex(n => n.measure === stepEntry.measure && Math.abs(n.beat - stepEntry.beat) < 0.05);
          if (idx >= 0) {
            const note = sorted[idx];
            const prev = idx > 0 ? sorted[idx - 1] : null;
            const next = idx < sorted.length - 1 ? sorted[idx + 1] : null;
            let info = `${note.pitch} at measure ${note.measure} beat ${note.beat} on staff "${staff?.name}" (voice "${voice.id}")`;
            if (prev) info += `. Previous note: ${prev.pitch} m${prev.measure} b${prev.beat}`;
            if (next) info += `. Next note: ${next.pitch} m${next.measure} b${next.beat}`;
            selectedNoteInfo = info;
          }
        }
      }
      // Branch on whether we have a score to revise. Splitting the call
      // here (vs. accessing a union after) keeps `patches` strongly typed
      // on the revise path without union-narrowing acrobatics.
      let resultScore: Score | undefined;
      let resultPatches: ScorePatch[] = [];
      let resultMessage = "";
      let resultWarnings: string[] = [];
      if (score) {
        const r = await requestReviseScore(prompt, score, effectiveSelection, selectedNoteInfo, conversation);
        resultScore = r.score;
        resultPatches = r.patches;
        resultMessage = r.message;
        resultWarnings = r.warnings;
      } else {
        const r = await requestCreateScore(prompt);
        resultScore = r.score;
        resultMessage = r.message;
        resultWarnings = r.warnings;
      }

      const hasChanges = score ? resultPatches.length > 0 : !!resultScore;

      if (resultScore && hasChanges) {
        setScore(resultScore);
      } else if (resultPatches.length > 0) {
        applyPatches(resultPatches);
      }

      if (resultWarnings.length) {
        setWarnings(resultWarnings);
      }

      if (hasChanges) {
        setLastOperation({
          prompt,
          type: "ai",
          conversation,
          patches: resultPatches.length > 0 ? resultPatches : undefined,
          selection: selection ?? undefined,
        });
      }

      addMessage({
        id: uuidv4(),
        role: "assistant",
        content: resultMessage || (score ? "Score updated." : "Score created."),
        timestamp: Date.now(),
      });
    } catch (err: any) {
      logEvent({ event: "error", name: "ai_request", scoreType: scoreTypeOf(score) });
      addMessage({
        id: uuidv4(),
        role: "assistant",
        content: `Error: ${err.message}`,
        timestamp: Date.now(),
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const replayLastOperation = async () => {
    if (!score || !lastOperation) return;

    const sel = selection ?? undefined;

    if (lastOperation.type === "builtin" && lastOperation.builtinCommand) {
      const cmd = BUILTIN_COMMANDS.find(
        (c) => c.name === lastOperation.builtinCommand
      );
      if (cmd) {
        const newScore = cmd.execute(score, sel);
        setScore(newScore);
        setLastOperation({ ...lastOperation, selection: sel });
        addMessage({
          id: uuidv4(),
          role: "assistant",
          content: `Replayed: ${cmd.description}${sel ? ` (measures ${sel.startMeasure}-${sel.endMeasure})` : ""}.`,
          timestamp: Date.now(),
        });
      }
      return;
    }

    // Replay AI operation with new selection — same dispatcher as the
    // first run (server route in dev, direct browser call on static).
    if (!aiAvailable()) {
      addMessage({ id: uuidv4(), role: "assistant", content: aiUnavailableMessage(), timestamp: Date.now() });
      return;
    }
    setIsGenerating(true);
    try {
      const data = await requestReviseScore(lastOperation.prompt, score, sel, undefined, lastOperation.conversation);

      if (data.score) {
        setScore(data.score);
      } else if (data.patches.length > 0) {
        applyPatches(data.patches);
      }

      setLastOperation({ ...lastOperation, selection: sel, patches: data.patches });
      addMessage({
        id: uuidv4(),
        role: "assistant",
        content: `Replayed "${lastOperation.prompt}"${sel ? ` on measures ${sel.startMeasure}-${sel.endMeasure}` : ""}.`,
        timestamp: Date.now(),
      });
    } catch (err: any) {
      addMessage({
        id: uuidv4(),
        role: "assistant",
        content: `Replay error: ${err.message}`,
        timestamp: Date.now(),
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const selectionLabel = selection
    ? `m${selection.startMeasure}${selection.endMeasure !== selection.startMeasure ? `-${selection.endMeasure}` : ""}`
    : null;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-white/10">
        <h2 className="font-semibold text-gray-100 text-sm tracking-wide">AI Assistant</h2>
        <p className="text-[10px] text-gray-500 mt-0.5">
          Describe the music you want to create or edit
        </p>
      </div>

      {/* No-LLM-key banner — shown above the messages list. Stays visible
          while the panel has no key configured so the user always has a
          path to fix it without hunting through menus. */}
      {noKeyAvailable && (
        <div className="px-4 py-3 border-b border-amber-500/30 bg-amber-500/10 text-[12px] text-amber-200">
          No LLM connected.{" "}
          {onOpenApiKeys ? (
            <button
              type="button"
              onClick={onOpenApiKeys}
              className="underline underline-offset-2 hover:text-amber-100"
            >
              Link your API key &rarr;
            </button>
          ) : (
            <span className="opacity-80">Add an API key from the Edit menu &rarr; API Keys.</span>
          )}
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {messages.length === 0 && (
          <div className="text-center text-gray-500 text-xs mt-8 space-y-3">
            <p className="text-2xl opacity-40">&#9833;</p>
            <p className="text-gray-400">Describe a score to get started</p>
            <div className="space-y-1.5 text-[11px] text-gray-600">
              <p className="bg-white/5 rounded-lg px-3 py-1.5 cursor-default hover:bg-white/10 transition-colors">&quot;4/4 time, key of G, lead sheet with chord symbols&quot;</p>
              <p className="bg-white/5 rounded-lg px-3 py-1.5 cursor-default hover:bg-white/10 transition-colors">&quot;SATB hymn in D major, 8 measures&quot;</p>
              <p className="bg-white/5 rounded-lg px-3 py-1.5 cursor-default hover:bg-white/10 transition-colors">&quot;12-bar blues in F with walking bass&quot;</p>
            </div>
          </div>
        )}
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`text-[13px] rounded-xl px-3 py-2 leading-relaxed ${
              msg.role === "user"
                ? "bg-blue-600 text-white ml-6"
                : "bg-white/10 text-gray-200 mr-4"
            }`}
          >
            {msg.content}
          </div>
        ))}
        {isGenerating && (
          <div className="bg-white/10 text-gray-400 rounded-xl px-3 py-2 text-sm mr-4">
            <span className="inline-flex gap-1">
              <span className="animate-bounce">.</span>
              <span className="animate-bounce" style={{ animationDelay: "0.1s" }}>.</span>
              <span className="animate-bounce" style={{ animationDelay: "0.2s" }}>.</span>
            </span>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Replay button */}
      {lastOperation && score && (
        <div className="px-3 py-2 border-t border-white/5">
          <button
            onClick={replayLastOperation}
            disabled={isGenerating}
            className="w-full px-3 py-1.5 text-[11px] font-medium text-purple-300 bg-purple-500/15 hover:bg-purple-500/25 rounded-lg disabled:opacity-50 transition-colors text-left"
          >
            &#x21bb; Replay &quot;{lastOperation.prompt.slice(0, 40)}
            {lastOperation.prompt.length > 40 ? "..." : ""}&quot;
            {selectionLabel ? ` on ${selectionLabel}` : ""}
          </button>
        </div>
      )}

      {/* Selection indicator */}
      {selectionLabel && (
        <div className="px-3 py-1.5 bg-blue-500/10 border-t border-blue-500/20 text-[11px] text-blue-300">
          Selection: {selectionLabel}
          {selection?.staffIds && ` (${selection.staffIds.length} staves)`}
          {" "}&mdash; edits apply to selection
        </div>
      )}

      {/* Input */}
      <form onSubmit={handleSubmit} className="p-3 border-t border-white/10">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              score
                ? selectionLabel
                  ? `Edit ${selectionLabel}...`
                  : "Describe changes..."
                : "Describe the score you want..."
            }
            disabled={isGenerating}
            className="flex-1 px-3 py-2 text-sm bg-white/5 border border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/30 disabled:opacity-50 text-gray-200 placeholder-gray-600"
          />
          <button
            type="submit"
            disabled={isGenerating || !input.trim()}
            className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-xl hover:bg-blue-500 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            {isGenerating ? "..." : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}

function isReplayCommand(prompt: string): boolean {
  const lower = prompt.toLowerCase().trim();
  return (
    lower === "again" ||
    lower === "same" ||
    lower === "same thing" ||
    lower === "do it again" ||
    lower === "repeat" ||
    lower === "replay" ||
    lower === "do the same" ||
    lower === "do the same thing" ||
    lower.startsWith("same here") ||
    lower.startsWith("do that here") ||
    lower.startsWith("do the same here") ||
    lower.startsWith("apply that here") ||
    lower.startsWith("do this here")
  );
}
