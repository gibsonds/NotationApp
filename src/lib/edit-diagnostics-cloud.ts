"use client";
import { browserRequestHeaders, getSnapshot, subscribe } from "@/lib/auth";
import { clearEditTrace, isEditTraceRecording, startEditTrace, takeEditTraceBatch } from "@/lib/edit-trace";
import type { DiagnosticBatch } from "../../infra/lambda/edit-diagnostics-schema";

const PREFERENCE = "notation-app-edit-diagnostics-off";
const UPLOAD_MS = 120_000;
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";
let owner: string | null = null;
let pending: DiagnosticBatch | null = null;
let busy: AbortController | null = null;
let acknowledged = false;
const ownerNow = () => {
  const auth = getSnapshot();
  return auth.status === "signed-in" ? auth.verifiedAccount?.sub ?? null : null;
};

export function editDiagnosticsAllowed(): boolean {
  try { return window.localStorage.getItem(PREFERENCE) !== "1"; }
  catch { return false; }
}

export function applyEditDiagnosticsPreference() {
  const enabled = editDiagnosticsAllowed();
  const account = ownerNow();
  if (account !== owner || !enabled) {
    busy?.abort();
    pending = null;
    acknowledged = false;
    clearEditTrace();
    owner = account;
  }
  // The visible indicator and Tools control use the same state.
  if (enabled && account && !isEditTraceRecording()) startEditTrace();
}

export function setEditDiagnosticsAllowed(enabled: boolean) {
  try {
    window.localStorage.setItem(PREFERENCE, enabled ? "0" : "1");
  } catch {
    // Fail closed if preference cannot be saved.
    busy?.abort();
    pending = null;
    clearEditTrace();
    return;
  }
  applyEditDiagnosticsPreference();
}

export function didUploadEditDiagnostics() { return acknowledged; }
export function clearLocalEditDiagnostics() {
  busy?.abort();
  pending = null;
  clearEditTrace();
  applyEditDiagnosticsPreference();
}

async function flushEditDiagnostics() {
  if (busy || !owner || owner !== ownerNow() || !editDiagnosticsAllowed() || !isEditTraceRecording()) return;
  // Production runs the authenticated API on the same origin; don't use
  // another deployment or a third-party collector for diagnostic data.
  if (API_BASE !== "/auth-api") return;
  const batch = pending ?? takeEditTraceBatch();
  if (!batch) return;
  pending = batch;
  const controller = new AbortController();
  busy = controller;
  try {
    const response = await fetch(`${API_BASE}/editing-diagnostics`, {
      method: "POST", credentials: "same-origin", keepalive: true,
      signal: controller.signal, headers: { "content-type": "application/json", ...browserRequestHeaders() },
      body: JSON.stringify(batch),
    });
    if (response.ok && pending === batch && !controller.signal.aborted) {
      acknowledged = true;
      pending = null;
    }
  } catch {
    // Retain this exact bounded batch for the next timer if still enabled.
  } finally {
    if (busy === controller) busy = null;
  }
}

export function attachEditDiagnostics() {
  applyEditDiagnosticsPreference();
  const disposeAuth = subscribe(applyEditDiagnosticsPreference);
  const onPreference = (event: StorageEvent) => {
    if (event.key === PREFERENCE || event.key === null) applyEditDiagnosticsPreference();
  };
  const flush = () => { void flushEditDiagnostics(); };
  const interval = window.setInterval(flush, UPLOAD_MS);
  window.addEventListener("storage", onPreference);
  window.addEventListener("online", flush);
  window.addEventListener("pagehide", flush);
  return () => {
    window.clearInterval(interval);
    window.removeEventListener("storage", onPreference);
    window.removeEventListener("online", flush);
    window.removeEventListener("pagehide", flush);
    disposeAuth();
  };
}

export async function readOwnEditDiagnostics(): Promise<unknown[]> {
  const account = ownerNow();
  if (API_BASE !== "/auth-api" || !account) throw new Error("Sign in to see your uploaded reports.");
  const response = await fetch(`${API_BASE}/editing-diagnostics`, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok || ownerNow() !== account) throw new Error("Could not load your reports.");
  const data = await response.json();
  return Array.isArray(data.batches) ? data.batches : [];
}
