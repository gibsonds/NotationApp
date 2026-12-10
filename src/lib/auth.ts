"use client";

import {combinedReviewId,pendingCombinedReview} from "./rehearsal-combined";

/**
 * OAuth42 session management for the authenticated instance (issue #74).
 *
 * Standalone module (same pattern as song-cloud.ts keeps the device id out
 * of the zustand store). Active only when BOTH NEXT_PUBLIC_OAUTH_ISSUER and
 * NEXT_PUBLIC_OAUTH_CLIENT_ID are baked into the build — the legacy Pages
 * build sets neither, so every export is inert there and the legacy
 * instance behaves exactly as before.
 *
 * Flow: Authorization Code + PKCE. The code/refresh exchanges go through
 * OUR API's /oauth broker (OAuth42 advertises no public-client token auth;
 * the client secret lives in Secrets Manager, never in this bundle). PKCE is
 * still end-to-end: the verifier never leaves this browser except to our
 * own broker, which forwards it to the IdP.
 */

import { clearAllApiKeys } from "@/lib/api-key-store";
import { invalidateSongbookScope, songbookScopeIsCurrent } from "@/lib/songbook-storage";
import { challengeS256, generateVerifier, randomState } from "@/lib/pkce";
import { clearSongBrowserIntent, rememberSongBrowserIntent } from "@/lib/songbook-browser-intent";
import { chooseSongbook, songbookPreferenceKey } from "@/lib/songbook-preference";
import { readPendingInvitation } from "@/lib/pending-invitation";

export const OAUTH_ISSUER = process.env.NEXT_PUBLIC_OAUTH_ISSUER ?? "";
export const OAUTH_CLIENT_ID = process.env.NEXT_PUBLIC_OAUTH_CLIENT_ID ?? "";
export const AUTH_ENABLED = !!(OAUTH_ISSUER && OAUTH_CLIENT_ID);
// Explicit build-time opt-in only. Register/review the provider's email scope
// and matching backend verified-mailbox contract before enabling either flag.
const VERIFIED_EMAIL_SCOPE_ENABLED =
  process.env.NEXT_PUBLIC_MULTI_BOOK_INVITES === "1" &&
  process.env.NEXT_PUBLIC_VERIFIED_EMAIL_INVITES === "1";

export const COOKIE_SESSIONS = process.env.NEXT_PUBLIC_COOKIE_SESSIONS === "1";
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";
export const browserRequestHeaders = (): Record<string, string> => COOKIE_SESSIONS ? { "x-notation-request": "1" } : {};
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const TOKENS_KEY = "notation-app-auth";
const ACTIVE_BOOK_KEY = "notation-app-active-songbook";
const PKCE_KEY = "notation-app-pkce"; // sessionStorage: {verifier,state}
const REFRESH_EARLY_MS = 60_000;

export interface SessionClaims {
  sub: string;
  email?: string;
  name?: string;
}

export interface Membership {
  songbookId: string;
  name: string;
  role: "owner" | "editor" | "viewer";
}

export type AuthStatus = "signed-out" | "signed-in" | "expired";

export interface AuthSnapshot {
  status: AuthStatus;
  claims: SessionClaims | null;
  memberships: Membership[];
  activeSongbookId: string | null;
  /** In-memory, authenticated /me identity only; never decoded or cached profile claims. */
  verifiedAccount: { sub: string } | null;
}

interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  /** ms epoch when access_token expires. */
  expires_at: number;
  claims: SessionClaims;
}

// ── Reactive snapshot (useSyncExternalStore-compatible) ────────────────────

let snapshot: AuthSnapshot = {
  status: "signed-out",
  claims: null,
  memberships: [],
  activeSongbookId: null,
  verifiedAccount: null,
};
let sessionGeneration = 0;
let latestMeRequest = 0;
const listeners = new Set<() => void>();

function emit(next: Partial<AuthSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const l of listeners) l();
}

export function subscribe(cb: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onSessionStorage);
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onSessionStorage);
  };
}

function clearVerifiedAccount(): void {
  sessionGeneration++;
  emit({ verifiedAccount: null });
}
function onSessionStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== TOKENS_KEY && event.key !== ACTIVE_BOOK_KEY) return;
  clearSongBrowserIntent();
  clearVerifiedAccount();
  // The page reloads on scope changes. Same-account token refreshes can
  // reverify display metadata without changing the page's storage namespace.
  if (songbookScopeIsCurrent()) void loadMe().catch(() => {});
}

export function getSnapshot(): AuthSnapshot {
  return snapshot;
}

// ── Token persistence ──────────────────────────────────────────────────────

function storageMarker(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function readTokens(): StoredTokens | null {
  try {
    const raw = localStorage.getItem(TOKENS_KEY);
    return raw ? (JSON.parse(raw) as StoredTokens) : null;
  } catch {
    return null;
  }
}

function writeTokens(t: StoredTokens | null, required = false): void {
  try {
    if (t) localStorage.setItem(TOKENS_KEY, JSON.stringify(t));
    else localStorage.removeItem(TOKENS_KEY);
  } catch {
    if (required) {
      invalidateSongbookScope();
      clearVerifiedAccount();
      throw new Error("Account could not be saved on this device. Allow browser storage and try again.");
    }
    /* quota/blocked — session becomes memory-only, re-login after reload */
  }
}

/** Display-only claims from an unverified JWT payload (the server does the
 *  real verification on every API call). */
export function decodeClaims(jwt: string): SessionClaims | null {
  try {
    const payload = JSON.parse(
      atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))
    ) as Record<string, unknown>;
    if (typeof payload.sub !== "string") return null;
    return {
      sub: payload.sub,
      ...(typeof payload.email === "string" ? { email: payload.email } : {}),
      ...(typeof payload.name === "string" ? { name: payload.name } : {}),
    };
  } catch {
    return null;
  }
}

// ── Sign-in flow ───────────────────────────────────────────────────────────

/** The registered redirect URI: the app's own root. */
export function redirectUri(): string {
  return `${window.location.origin}${BASE_PATH}/`;
}

export async function beginSignIn(): Promise<void> {
  if (!AUTH_ENABLED) return;
  clearSongBrowserIntent();
  clearVerifiedAccount();
  const invite = new URLSearchParams(window.location.search).get("invite");
  if (invite) sessionStorage.setItem("notation-app-pending-invite", invite);
  const rehearsal = combinedReviewId.safeParse(new URLSearchParams(window.location.search).get("rehearsal"));
  if (rehearsal.success) sessionStorage.setItem(pendingCombinedReview, rehearsal.data);
  const verifier = generateVerifier();
  const state = randomState();
  const nonce = generateVerifier();
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, nonce }));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: OAUTH_CLIENT_ID,
    redirect_uri: redirectUri(),
    // No offline_access: OAuth42 rejects it as an unregistered scope
    // ("Scope 'offline_access' is not allowed") — refresh tokens are
    // governed by the app's Refresh Token grant type instead.
    scope: VERIFIED_EMAIL_SCOPE_ENABLED ? "openid email" : "openid",
    state,
    nonce,
    code_challenge: await challengeS256(verifier),
    code_challenge_method: "S256",
  });
  window.location.assign(`${OAUTH_ISSUER}/oauth2/authorize?${params}`);
}

/** Handle the ?code=&state= callback. Returns true when a session was
 *  established (caller strips the params and refreshes UI). */
export async function completeSignIn(code: string, state: string): Promise<boolean> {
  if (!AUTH_ENABLED) return false;
  let stash: { verifier: string; state: string; nonce?: string } | null = null;
  try {
    stash = JSON.parse(sessionStorage.getItem(PKCE_KEY) ?? "null");
  } catch {
    stash = null;
  }
  sessionStorage.removeItem(PKCE_KEY);
  if (!stash || stash.state !== state) {
    console.warn("[auth] state mismatch — ignoring callback");
    return false;
  }
  clearSongBrowserIntent();
  clearVerifiedAccount();
  const res = await fetch(`${API_BASE}/oauth/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json", ...browserRequestHeaders() },
    body: JSON.stringify({
      code,
      code_verifier: stash.verifier,
      redirect_uri: redirectUri(),
      nonce: stash.nonce,
    }),
  });
  if (!res.ok) {
    console.warn("[auth] code exchange failed", res.status);
    return false;
  }
  if (COOKIE_SESSIONS) {
    const memberships = await loadMe();
    if (memberships.length) rememberSignedInBrowser();
    return memberships.length > 0;
  }
  const body = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    id_token?: string;
  };
  if (!body.access_token) return false;
  const claims =
    (body.id_token && decodeClaims(body.id_token)) ||
    decodeClaims(body.access_token) || { sub: "unknown" };
  writeTokens({
    access_token: body.access_token,
    ...(body.refresh_token ? { refresh_token: body.refresh_token } : {}),
    expires_at: Date.now() + (body.expires_in ?? 3600) * 1000,
    claims,
  }, true);
  emit({ status: "signed-in", claims });
  const memberships = await loadMe();
  if (memberships.length) rememberSignedInBrowser();
  return memberships.length > 0;
}

function rememberSignedInBrowser(): void {
  if (snapshot.status === "signed-in" && snapshot.verifiedAccount && !readPendingInvitation()) {
    rememberSongBrowserIntent(snapshot.verifiedAccount.sub, snapshot.activeSongbookId);
  }
}

export async function signOut(clearDevice = false): Promise<void> {
  clearSongBrowserIntent();
  clearVerifiedAccount();
  if (COOKIE_SESSIONS) {
    const res = await fetch(`${API_BASE}/oauth/logout`, { method: "POST", headers: browserRequestHeaders() });
    if (!res.ok) throw new Error("Could not end the session. Check your connection and try again.");
  }
  writeTokens(null);
  emit({ status: "signed-out", claims: null, memberships: [], activeSongbookId: null, verifiedAccount: null });
  clearAllApiKeys();
  if (clearDevice) {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("notation-app-") || key.startsWith("notationapp-")) localStorage.removeItem(key);
    }
    if (!indexedDB.databases) throw new Error("Signed out. This browser requires clearing cached songs through its site-data settings.");
    for (const db of await indexedDB.databases()) if (db.name?.startsWith("notationapp-")) {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(db.name!);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(new Error("Signed out, but cached songs could not be cleared. Clear this site's data in your browser settings."));
        request.onblocked = () => reject(new Error("Signed out, but another Charts tab is keeping cached songs open. Close other Charts tabs and clear this site's data in your browser settings."));
      });
    }
  }
  try {
    localStorage.removeItem(ACTIVE_BOOK_KEY);
  } catch {
    /* ignore */
  }
  emit({ status: "signed-out", claims: null, memberships: [], activeSongbookId: null });
  window.location.reload();
}

// ── Access token with single-flight refresh ────────────────────────────────

let refreshInFlight: Promise<string | null> | null = null;

export async function getAccessToken(): Promise<string | null> {
  if (!AUTH_ENABLED) return null;
  if (COOKIE_SESSIONS) return "cookie-session"; // Presence is verified by the server, never a credential.
  const t = readTokens();
  if (!t) return null;
  if (Date.now() < t.expires_at - REFRESH_EARLY_MS) return t.access_token;
  if (!t.refresh_token) {
    markExpired(t);
    return null;
  }
  if (!refreshInFlight) {
    refreshInFlight = doRefresh(t).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function doRefresh(t: StoredTokens): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/oauth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browserRequestHeaders() },
      body: JSON.stringify({ refresh_token: t.refresh_token }),
    });
    if (readTokens()?.access_token !== t.access_token) return null;
    if (!res.ok) {
      markExpired(t);
      return null;
    }
    const body = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!body.access_token) {
      markExpired(t);
      return null;
    }
    const next: StoredTokens = {
      access_token: body.access_token,
      // Rotation: keep the new refresh token when issued, else the old one.
      refresh_token: body.refresh_token ?? t.refresh_token,
      expires_at: Date.now() + (body.expires_in ?? 3600) * 1000,
      claims: t.claims,
    };
    if (readTokens()?.access_token !== t.access_token) return null;
    writeTokens(next);
    if (snapshot.status !== "signed-in") emit({ status: "signed-in", claims: t.claims });
    return next.access_token;
  } catch {
    // Network blip — keep tokens, report unavailable for this call.
    return null;
  }
}

function markExpired(t: StoredTokens): void {
  // Keep claims for the "signed in as X — session expired" UI.
  writeTokens(null);
  clearSongBrowserIntent();
  clearVerifiedAccount();
  emit({ status: "expired", claims: t.claims, verifiedAccount: null });
}

/** Called by song-cloud on a 401 that carried a token: the token was
 *  revoked/invalid server-side. */
export function invalidateSession(): void {
  if (COOKIE_SESSIONS) {
    clearSongBrowserIntent();
    clearVerifiedAccount();
    emit({ status: "expired", claims: null, memberships: [], activeSongbookId: null });
    return;
  }
  const t = readTokens();
  if (t) markExpired(t);
}

// ── Memberships / active songbook ──────────────────────────────────────────

export function getActiveSongbookId(): string | null {
  if (snapshot.activeSongbookId) return snapshot.activeSongbookId;
  try {
    return localStorage.getItem(ACTIVE_BOOK_KEY);
  } catch {
    return null;
  }
}

export const BeforeSongbookSwitchEvent = "notation-before-songbook-switch";

export function setActiveSongbook(id: string, reload = true, options: { reopenMySongs?: boolean } = {}): void {
  if (reload && !snapshot.memberships.some(m => m.songbookId === id)) {
    throw new Error("You do not belong to that songbook.");
  }
  if (reload && (snapshot.status !== "signed-in" || !snapshot.verifiedAccount)) {
    throw new Error("Wait for your account to finish signing in, then choose a songbook.");
  }
  const sameBook = reload && id === snapshot.activeSongbookId;
  if (reload && !sameBook && !window.dispatchEvent(new Event(BeforeSongbookSwitchEvent, { cancelable: true }))) {
    throw new Error("Stop and save the rehearsal recording before switching songbooks.");
  }
  if (reload) clearSongBrowserIntent();
  const preferenceKey = reload && snapshot.verifiedAccount ? songbookPreferenceKey(snapshot.verifiedAccount.sub) : null;
  const previousPreference = preferenceKey ? storageMarker(preferenceKey) : null;
  try {
    // Save the explicit, verified-account choice before changing the page's
    // active namespace. A quota failure must not strand a running editor in a
    // changed scope or turn a failed switch into a different next-login choice.
    if (preferenceKey) localStorage.setItem(preferenceKey, id);
    localStorage.setItem(ACTIVE_BOOK_KEY, id);
  } catch {
    if (preferenceKey) {
      try {
        if (previousPreference === null) localStorage.removeItem(preferenceKey);
        else localStorage.setItem(preferenceKey, previousPreference);
      } catch { /* Existing page scope remains unchanged. */ }
    }
    throw new Error("Songbook could not be selected. Allow browser storage and try again.");
  }
  if (sameBook) return;
  if (reload && options.reopenMySongs && snapshot.status === "signed-in" && snapshot.verifiedAccount) {
    rememberSongBrowserIntent(snapshot.verifiedAccount.sub, id);
  }
  if (reload) clearVerifiedAccount();
  emit({ activeSongbookId: id });
  if (reload) window.location.reload();
}

/** GET /me — verify identity/memberships, then restore this account's choice or
 * offer an unambiguous navigation default. UUID order is not a preference. */
export async function loadMe(): Promise<Membership[]> {
  const generation = sessionGeneration;
  const request = ++latestMeRequest;
  const beforeToken = storageMarker(TOKENS_KEY);
  const token = await getAccessToken();
  if (!token || generation !== sessionGeneration || (COOKIE_SESSIONS && beforeToken !== storageMarker(TOKENS_KEY))) return [];
  const credentialMarker = storageMarker(TOKENS_KEY);
  const bookMarker = storageMarker(ACTIVE_BOOK_KEY);
  const res = await fetch(`${API_BASE}/me`, {
    headers: COOKIE_SESSIONS ? browserRequestHeaders() : { authorization: `Bearer ${token}` },
  });
  const stillCurrent = () => generation === sessionGeneration && request === latestMeRequest &&
    credentialMarker === storageMarker(TOKENS_KEY) && bookMarker === storageMarker(ACTIVE_BOOK_KEY);
  if (!stillCurrent()) return [];
  if (!res.ok) {
    clearVerifiedAccount();
    if (res.status === 401 && COOKIE_SESSIONS) { writeTokens(null); emit({ status: "signed-out", claims: null, memberships: [], activeSongbookId: null }); }
    return [];
  }
  const body = (await res.json()) as {
    sub: string;
    email?: string;
    name?: string;
    memberships: Membership[];
  };
  if (!stillCurrent() || typeof body.sub !== "string" || !body.sub) return [];
  const currentTokens = readTokens();
  if (!COOKIE_SESSIONS && (!currentTokens || currentTokens.access_token !== token)) return [];
  // /me is the verified identity; persist it for the next page's cache scope.
  if (COOKIE_SESSIONS) {
    // Identity metadata for cache isolation only. No access/refresh token.
    try { localStorage.setItem(TOKENS_KEY, JSON.stringify({ claims: { sub: body.sub } })); }
    catch {
      invalidateSongbookScope();
      clearVerifiedAccount();
      throw new Error("Account could not be saved on this device. Allow browser storage and try again.");
    }
  } else writeTokens({ ...currentTokens!, claims: { sub: body.sub } }, true);
  const memberships = Array.isArray(body.memberships) ? body.memberships : [];
  const current = getActiveSongbookId();
  const active = chooseSongbook({
    sub: body.sub, memberships,
    verifiedCurrentSub: snapshot.verifiedAccount?.sub ?? null,
    currentBookId: snapshot.activeSongbookId,
    preferredBookId: storageMarker(songbookPreferenceKey(body.sub)),
  });
  if (active && active !== current) {
    try { setActiveSongbook(active, false); }
    catch (err) { invalidateSongbookScope(); clearVerifiedAccount(); throw err; }
  }
  else if (!active && current) {
    try { localStorage.removeItem(ACTIVE_BOOK_KEY); }
    catch {
      invalidateSongbookScope();
      clearVerifiedAccount();
      throw new Error("Songbook could not be selected. Allow browser storage and try again.");
    }
  }
  emit({
    memberships,
    activeSongbookId: active,
    status: "signed-in",
    claims: {
      sub: body.sub,

    },
    verifiedAccount: { sub: body.sub },
  });
  return memberships;
}

// ── Legacy device import ───────────────────────────────────────────────────

const IMPORT_DONE_KEY = "notation-app-import-done";

export function legacyImportDone(): boolean {
  try {
    return localStorage.getItem(IMPORT_DONE_KEY) === "1";
  } catch {
    return false;
  }
}

/** One-shot copy of this browser's legacy device songbook into the active
 *  songbook (server reads the old table; see infra/lambda/import.ts).
 *  Returns the copy counts, or null on failure. */
export async function importLegacyDevice(
  deviceId: string
): Promise<{ songs: number; versions: number } | null> {
  const token = await getAccessToken();
  const songbookId = getActiveSongbookId();
  if (!token || !songbookId) return null;
  const res = await fetch(`${API_BASE}/import-device`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(COOKIE_SESSIONS ? browserRequestHeaders() : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ deviceId, songbookId }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { songs: number; versions: number };
  try {
    localStorage.setItem(IMPORT_DONE_KEY, "1");
  } catch {
    /* ignore */
  }
  return body;
}

/** Rehydrate session state at app start (called once from page.tsx). */
export async function initAuth(): Promise<void> {
  if (!AUTH_ENABLED || typeof window === "undefined") return;
  const t = readTokens();
  if (COOKIE_SESSIONS) {
    if (t?.access_token && t.access_token !== "cookie-session") {
      // Upgrade an existing browser session, then erase the old credentials.
      try {
        await fetch(`${API_BASE}/oauth/session`, { method: "POST", headers: { ...browserRequestHeaders(), "content-type": "application/json", authorization: `Bearer ${t.access_token}` }, body: "{}" });
      } finally { localStorage.setItem(TOKENS_KEY, JSON.stringify({ claims: { sub: t.claims.sub } })); }
    }
    await loadMe();
    if (!songbookScopeIsCurrent()) window.location.reload();
    return;
  }
  if (!t) return;
  emit({ status: "signed-in", claims: t.claims });
  await loadMe();
  if (!songbookScopeIsCurrent()) window.location.reload();
}
